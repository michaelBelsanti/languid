//! One queue for both tabs, and an anonymous CDN connection pool separate from the API.
use super::{Feed, Languid};
use crate::api::Client;
use gpui::{Context, RenderImage};
use ring::digest::{SHA256, digest};
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{Cursor, Read, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

const CDN: &str = "https://cdn.bsky.app/";
const SLOTS: usize = 6;
const MAX_BYTES: u64 = 4 << 20;
const MAX_CACHED: u64 = 32 << 10;
type Picture = Arc<RenderImage>;

#[derive(Debug)]
struct Request {
    url: String,
    avatar: bool,
    retry: bool,
}

impl Request {
    fn source(&self) -> String {
        if self.avatar && !self.retry && self.url.starts_with("https://cdn.bsky.app/img/avatar/") {
            self.url.replacen("/img/avatar/", "/img/avatar_thumbnail/", 1)
        } else {
            self.url.clone()
        }
    }
}

#[derive(Default)]
struct Queue {
    pending: VecDeque<Request>,
    active: HashSet<String>,
    wanted: HashSet<String>,
}

impl Queue {
    fn reset(&mut self) {
        // Let existing requests finish. The next tab can share them and doesn't get six more slots.
        self.pending.clear();
        self.wanted.clear();
    }

    fn page(&mut self, page: &Feed, ready: &HashMap<String, Picture>) {
        let mut add = |url: &str, avatar| {
            if url.starts_with(CDN) && self.wanted.insert(url.to_owned()) && !ready.contains_key(url) && !self.active.contains(url) {
                self.pending.push_back(Request { url: url.to_owned(), avatar, retry: false });
            }
        };
        // First screen's faces first, without burying its pictures under another 25 avatars.
        for rows in page.posts.chunks(SLOTS) {
            for url in rows.iter().filter_map(|p| p.author.avatar.as_deref()) {
                add(url, true);
            }
            for post in rows {
                for image in post.images.iter().take(4) {
                    add(&image.thumb, false);
                }
                if let Some(url) = post.external.as_ref().and_then(|e| e.thumb.as_deref()) {
                    add(url, false);
                }
            }
        }
        for url in page.notices.iter().filter_map(|n| n.author.avatar.as_deref()) {
            add(url, true);
        }
    }

    fn start(&mut self) -> Option<Request> {
        if self.active.len() >= SLOTS { return None; }
        let req = self.pending.pop_front()?;
        self.active.insert(req.url.clone());
        Some(req)
    }

    fn finish(&mut self, mut req: Request, result: Option<Picture>, ready: &mut HashMap<String, Picture>) -> bool {
        self.active.remove(&req.url);
        if !self.wanted.contains(&req.url) { return false; }
        if let Some(image) = result {
            ready.insert(req.url, image);
            return true;
        }
        // One more chance for a failed avatar, behind the first attempts, using the original
        // URL if the CDN couldn't make a thumbnail. Failures never enter the image cache.
        if req.avatar && !req.retry {
            req.retry = true;
            self.pending.push_back(req);
        }
        false
    }
}

#[derive(Default)]
pub(crate) struct Pictures {
    queue: Queue,
    ready: HashMap<String, Picture>,
    http: Option<ureq::Agent>,
    disk: Option<Arc<Disk>>,
}

impl Pictures {
    pub(super) fn reset(&mut self) { self.queue.reset(); }

    pub(super) fn get(&self, url: &str) -> Option<Picture> { self.ready.get(url).cloned() }

    pub(crate) fn clear(&mut self, client: Option<&Client>, cx: &mut Context<Languid>) {
        let old = std::mem::take(self);
        for image in old.ready.into_values() { cx.drop_image(image, None); }
        // Also clear the previous launch's cache if this session never opened Bluesky.
        if let Some(disk) = old.disk.or_else(|| Disk::for_client(client)) {
            cx.spawn(async move |_, _| blocking::unblock(move || disk.clear()).await).detach();
        }
    }
}

impl Languid {
    pub(super) fn bluesky_pictures(&mut self, page: &Feed, cx: &mut Context<Self>) {
        let pics = &mut self.bluesky.pictures;
        pics.queue.page(page, &pics.ready);
        // Never evict a row the user can scroll back to. Bound the extra decoded images
        // we keep warm across tab changes and release their textures on eviction.
        let mut spare = 16 << 20;
        pics.ready.retain(|url, image| {
            if pics.queue.wanted.contains(url) { return true; }
            let bytes = image.as_bytes(0).map_or(0, |b| b.len());
            if bytes <= spare {
                spare -= bytes;
                true
            } else {
                cx.drop_image(image.clone(), None);
                false
            }
        });
        if pics.disk.is_none() { pics.disk = Disk::for_client(self.client.as_ref()); }
        self.load_pictures(cx);
    }

    fn load_pictures(&mut self, cx: &mut Context<Self>) {
        let epoch = self.session_epoch;
        let pics = &mut self.bluesky.pictures;
        while let Some(req) = pics.queue.start() {
            let http = pics.http.get_or_insert_with(cdn_agent).clone();
            let disk = pics.disk.clone();
            cx.spawn(async move |this, cx| {
                let (req, image) = blocking::unblock(move || {
                    let image = load(&req, disk.as_deref(), |url| download(&http, url));
                    (req, image)
                }).await;
                let _ = this.update(cx, |this, cx| {
                    if this.session_epoch != epoch { return; }
                    let pics = &mut this.bluesky.pictures;
                    if pics.queue.finish(req, image, &mut pics.ready) { cx.notify(); }
                    this.load_pictures(cx);
                });
            }).detach();
        }
    }
}

fn cdn_agent() -> ureq::Agent {
    ureq::AgentBuilder::new().redirects(0).timeout(Duration::from_secs(8)).max_idle_connections_per_host(SLOTS).build()
}

pub(crate) fn account_picture(url: &str) -> Option<Picture> {
    let response = cdn_agent().get(url).call().ok()?;
    if response.status() != 200 { return None; }
    decode(&bounded(response.into_reader(), MAX_BYTES)?, true)
}

fn download(http: &ureq::Agent, url: &str) -> Option<Vec<u8>> {
    if !url.starts_with(CDN) { return None; }
    let response = http.get(url).call().ok()?;
    if response.status() != 200 { return None; }
    bounded(response.into_reader(), MAX_BYTES)
}

fn bounded(reader: impl Read, limit: u64) -> Option<Vec<u8>> {
    let mut bytes = Vec::new();
    reader.take(limit + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= limit).then_some(bytes)
}

fn load(req: &Request, disk: Option<&Disk>, fetch: impl FnOnce(&str) -> Option<Vec<u8>>) -> Option<Picture> {
    if !req.url.starts_with(CDN) { return None; }
    let disk = disk.filter(|_| req.avatar);
    let key = digest(&SHA256, req.url.as_bytes());
    if let Some(hit) = disk.and_then(|d| d.read(key.as_ref())) { return Some(hit); }
    let bytes = fetch(&req.source())?;
    let image = decode(&bytes, req.avatar)?;
    if let Some(disk) = disk { let _ = disk.write(key.as_ref(), &bytes); }
    Some(image)
}

// The appview now returns extensionless URLs, often WebP. Decode before caching and pass
// pixels directly to GPUI, so a bad response can't leave a permanently blank asset.
fn decode(bytes: &[u8], avatar: bool) -> Option<Picture> {
    use image::{ImageDecoder, ImageFormat, ImageReader};
    let format = image::guess_format(bytes).ok()?;
    if !matches!(format, ImageFormat::Jpeg | ImageFormat::WebP | ImageFormat::Png) { return None; }
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(64 << 20);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().ok()?;
    let orientation = decoder.orientation().ok()?;
    let mut image = image::DynamicImage::from_decoder(decoder).ok()?;
    image.apply_orientation(orientation);
    if avatar && (image.width() > 128 || image.height() > 128) { image = image.thumbnail(128, 128); }
    let mut pixels = image.into_rgba8();
    for pixel in pixels.chunks_exact_mut(4) { pixel.swap(0, 2); } // GPUI uses BGRA.
    Some(Arc::new(RenderImage::new([image::Frame::new(pixels)])))
}

/// Private, best effort, no feed or URL index. 2,048 slots of at most 32 KiB each. A slot
/// collision is a miss, never another person's face: compare the entire URL hash first.
struct Disk {
    dir: PathBuf,
    closed: Mutex<bool>,
}

impl Disk {
    fn for_client(client: Option<&Client>) -> Option<Arc<Self>> {
        let login = &client?.login;
        if login.handle.is_empty() || cfg!(feature = "mock-smoke") { return None; }
        let scope = digest(&SHA256, format!("{}\0{}", login.url, login.handle).as_bytes());
        let dir = dirs::cache_dir()?.join("LanguidDesktop/bluesky-avatars-v1").join(data_encoding::HEXLOWER.encode(scope.as_ref()));
        Some(Arc::new(Self { dir, closed: Mutex::new(false) }))
    }

    fn slot(&self, key: &[u8]) -> PathBuf {
        self.dir.join(format!("{:03x}", u16::from_be_bytes([key[0], key[1]]) % 2048))
    }

    fn read(&self, key: &[u8]) -> Option<Picture> {
        let mut file = std::fs::File::open(self.slot(key)).ok()?;
        if file.metadata().ok()?.modified().ok()?.elapsed().ok()? > Duration::from_secs(7 * 86400) { return None; }
        let mut found = [0; 32];
        file.read_exact(&mut found).ok()?;
        if found != key { return None; }
        decode(&bounded(file, MAX_CACHED)?, true)
    }

    fn write(&self, key: &[u8], bytes: &[u8]) -> std::io::Result<()> {
        // Sign-out serializes with the short file write only, never with an HTTP request.
        let closed = self.closed.lock().unwrap();
        if *closed || bytes.len() as u64 > MAX_CACHED { return Ok(()); }
        std::fs::create_dir_all(&self.dir)?;
        let mut tmp = tempfile::NamedTempFile::new_in(&self.dir)?;
        tmp.write_all(key)?;
        tmp.write_all(bytes)?;
        tmp.persist(self.slot(key))?;
        Ok(())
    }

    fn clear(&self) {
        *self.closed.lock().unwrap() = true;
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn face(id: &str) -> String { format!("{CDN}img/avatar/plain/did:plc:test/{id}") }

    fn following() -> Feed {
        let posts: Vec<_> = ["z", "a", "z", "b", "c", "d", "e", "f"].iter().map(|id| json!({
            "author": {"handle":"who.test", "name":"Who", "avatar":face(id)},
            "uri":"at://a/b/c", "cid":"x", "root":{"uri":"at://a/b/c", "cid":"x"},
            "images":[{"thumb":format!("{CDN}0")}], "external":{"url":"https://example.org", "title":"hi", "thumb":"https://elsewhere.test/x"}
        })).collect();
        serde_json::from_value(json!({"posts":posts})).unwrap()
    }

    fn webp() -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        let pixels = image::RgbaImage::from_pixel(256, 256, image::Rgba([10,20,30,255]));
        pixels.write_to(&mut out, image::ImageFormat::WebP).unwrap();
        out.into_inner()
    }

    #[test]
    fn top_faces_before_cards_and_one_shared_limit_across_pages_and_tabs() {
        let mut q = Queue::default();
        let mut ready = HashMap::new();
        q.page(&following(), &ready);
        q.page(&following(), &ready);
        assert_eq!(q.pending.len(), 8);
        let first = q.start().unwrap();
        assert_eq!(first.url, face("z"));
        assert_eq!(first.source(), format!("{CDN}img/avatar_thumbnail/plain/did:plc:test/z"));
        for id in ["a", "b", "c", "d"] { assert_eq!(q.start().unwrap().url, face(id)); }
        let card = q.start().unwrap();
        assert_eq!(card.url, format!("{CDN}0"));
        assert!(q.start().is_none());
        q.reset();
        let notices: Feed = serde_json::from_value(json!({"notices":[
            {"reason":"like", "author":{"name":"Z", "handle":"z.test", "avatar":face("z")}},
            {"reason":"like", "author":{"name":"N", "handle":"n.test", "avatar":face("n")}}
        ]})).unwrap();
        q.page(&notices, &ready);
        assert_eq!(q.pending.len(), 1);
        assert!(q.start().is_none());
        assert!(!q.finish(card, decode(&webp(), false), &mut ready));
        assert_eq!(q.start().unwrap().url, face("n"));
        assert!(q.finish(first, decode(&webp(), true), &mut ready));
        q.reset();
        q.page(&notices, &ready);
        assert!(q.pending.is_empty());
    }

    #[test]
    fn failure_retries_once_with_original_then_can_load_on_refresh() {
        let mut q = Queue::default();
        let mut ready = HashMap::new();
        let mut page = following();
        page.posts.truncate(1);
        page.posts[0].images.clear();
        q.page(&page, &ready);
        let req = q.start().unwrap();
        assert!(!q.finish(req, None, &mut ready));
        let retry = q.start().unwrap();
        assert_eq!(retry.source(), face("z"));
        assert!(!q.finish(retry, None, &mut ready));
        assert!(q.start().is_none() && q.active.is_empty() && ready.is_empty());
        q.reset();
        q.page(&page, &ready);
        assert!(q.start().is_some());
    }

    #[test]
    fn validate_the_bytes_not_the_suffix_and_only_fetch_cdn() {
        for url in ["https://elsewhere.test/pic", "https://cdn.bsky.app.evil.test/", "http://cdn.bsky.app/a", "https://cdn.bsky.app@evil.test/"] {
            let req = Request { url: url.into(), avatar: true, retry: false };
            assert!(load(&req, None, |_| panic!("off CDN")).is_none());
        }
        assert!(bounded(&b"1234"[..], 3).is_none());
        assert!(decode(b"<html>not a picture</html>", true).is_none());
        assert!(decode(&webp()[..16], true).is_none());
        let image = decode(&webp(), true).unwrap();
        let bytes = image.as_bytes(0).unwrap();
        assert_eq!(bytes.len(), 128 * 128 * 4);
        assert_eq!(&bytes[..4], &[30,20,10,255]);
    }

    #[test]
    fn cold_warm_corrupt_expired_collision_and_sign_out() {
        let tmp = tempfile::tempdir().unwrap();
        let open = || Disk { dir: tmp.path().join("avatars"), closed: Mutex::new(false) };
        let req = Request { url: face("cid1"), avatar: true, retry: false };
        let key = digest(&SHA256, req.url.as_bytes());
        let key = key.as_ref();
        let disk = open();
        assert!(load(&req, Some(&disk), |_| Some(vec![1,2,3])).is_none());
        assert!(!disk.dir.exists());
        assert!(load(&req, Some(&disk), |_| Some(webp())).is_some());
        let disk = open();
        assert!(load(&req, Some(&disk), |_| panic!("warm launch hit network")).is_some());
        let mut other = key.to_vec();
        other[31] ^= 1;
        assert_eq!(disk.slot(&other), disk.slot(key));
        assert!(disk.read(&other).is_none());
        let slot = disk.slot(key);
        std::fs::File::open(&slot).unwrap().set_modified(std::time::UNIX_EPOCH).unwrap();
        assert!(disk.read(key).is_none());
        std::fs::write(&slot, [key, b"corrupt"].concat()).unwrap();
        assert!(load(&req, Some(&disk), |_| Some(webp())).is_some());
        assert!(disk.read(key).is_some());
        let other = Request { url: face("cid2"), avatar: true, retry: false };
        assert!(load(&other, Some(&disk), |_| None).is_none());
        disk.clear();
        disk.write(key, &webp()).unwrap();
        assert!(!disk.dir.exists());
    }

    #[test]
    #[ignore = "reads Bluesky's public test profile and avatar CDN"]
    fn live_avatar_cold_then_offline() {
        let profile: serde_json::Value = ureq::get("https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=bsky.app")
            .timeout(Duration::from_secs(10)).call().unwrap().into_json().unwrap();
        let req = Request { url: profile["avatar"].as_str().unwrap().into(), avatar: true, retry: false };
        let tmp = tempfile::tempdir().unwrap();
        let disk = Disk { dir: tmp.path().join("avatars"), closed: Mutex::new(false) };
        let http = cdn_agent();
        let start = std::time::Instant::now();
        let cold = load(&req, Some(&disk), |url| download(&http, url)).unwrap();
        let elapsed = start.elapsed();
        let start = std::time::Instant::now();
        let warm = load(&req, Some(&disk), |_| panic!("unexpected CDN request")).unwrap();
        eprintln!("cold {elapsed:?}, warm {:?}, size {:?}", start.elapsed(), warm.size(0));
        assert_eq!(cold.as_bytes(0), warm.as_bytes(0));
    }
}
