//! Resolve release.software directly, with no login. The PDS and download host are both
//! untrusted: only the independent release key can authorize a particular build and target.
use anyhow::{Context, Result, ensure};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use data_encoding::{BASE32_NOPAD, HEXLOWER};
use ring::{digest, signature};
use serde_json::{Value, json};
use std::{io::Read, time::Duration};

const DID: &str = "did:plc:ip5vhk6xvdfjdm2ls7rzaxat";
const NAME: &str = "languid-desktop";
const PDS: &str = "https://pds.languid.ai/xrpc/com.atproto.repo.getRecord";
const LIMIT: usize = 64 << 20;
fn uri(kind: &str, key: &str) -> String { format!("at://{DID}/software.release.{kind}/{key}") }
fn sha(bytes: &[u8]) -> digest::Digest { digest::digest(&digest::SHA256, bytes) }
fn cid(codec: u8, hash: &[u8]) -> String {
    let bytes = [&[1, codec, 0x12, 32][..], hash].concat();
    format!("b{}", BASE32_NOPAD.encode(&bytes).to_ascii_lowercase())
}
fn record_cid(value: &Value) -> Result<String> {
    Ok(cid(0x71, sha(&serde_ipld_dagcbor::to_vec(value)?).as_ref()))
}
fn version(s: &str) -> Result<[u16; 3]> {
    let mut parts = s.split('.');
    let mut result = [0; 3];
    for n in &mut result {
        let part = parts.next().context("missing version component")?;
        ensure!(part.len() <= 4 && !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()));
        *n = part.parse()?;
        ensure!(part == n.to_string());
    }
    ensure!(parts.next().is_none());
    Ok(result)
}
fn get(req: ureq::Request, limit: usize) -> Result<Vec<u8>> {
    let res = req.set("Accept-Encoding", "identity").call()?;
    ensure!(res.status() == 200 && res.header("Content-Encoding").is_none_or(|v| v == "identity"));
    if let Some(n) = res.header("Content-Length") { ensure!(n.parse::<usize>()? <= limit); }
    let mut bytes = Vec::new();
    res.into_reader().take(limit as u64 + 1).read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= limit);
    Ok(bytes)
}
fn client() -> ureq::Agent {
    ureq::AgentBuilder::new().redirects(0).timeout_connect(Duration::from_secs(8))
        .timeout(Duration::from_secs(45)).user_agent(concat!("languid-desktop/", env!("CARGO_PKG_VERSION"))).build()
}

// Only produced by successful verification below. No URL is taken from a record.
pub struct Artifact {
    pub version: String,
    url: String,
    size: usize,
    hash: Vec<u8>,
}
impl Artifact {
    pub fn verify_bytes(&self, bytes: &[u8]) -> Result<()> {
        ensure!(bytes.len() == self.size && sha(bytes).as_ref() == self.hash, "wrong Desktop archive");
        Ok(())
    }
    pub fn download(&self) -> Result<Vec<u8>> {
        let bytes = get(client().get(&self.url), self.size)?;
        self.verify_bytes(&bytes)?;
        Ok(bytes)
    }
}

pub fn latest(current: &str) -> Result<Option<Artifact>> {
    let key = STANDARD.decode(include_str!("../release/public-key.txt").trim())?;
    let agent = client();
    resolve(current, &key, |kind, rkey| {
        let req = agent.get(PDS).query("repo", DID).query("collection", &format!("software.release.{kind}")).query("rkey", rkey);
        Ok(serde_json::from_slice(&get(req, 64 << 10)?)?)
    })
}

fn resolve(current: &str, key: &[u8], fetch: impl Fn(&str, &str) -> Result<Value>) -> Result<Option<Artifact>> {
    let read = |kind: &str, rkey: &str, link: Option<&Value>| -> Result<Value> {
        let mut record = fetch(kind, rkey)?;
        let value = record.get_mut("value").context("missing record")?.take();
        ensure!(value["$type"] == format!("software.release.{kind}"));
        ensure!(record["uri"] == uri(kind, rkey) && record["cid"] == record_cid(&value)?, "wrong record or CID");
        if let Some(link) = link {
            ensure!(link["uri"] == record["uri"] && link["cid"] == record["cid"], "broken release reference");
        }
        Ok(value)
    };
    let project = uri("project", NAME);
    let p = read("project", NAME, None)?;
    ensure!(p["name"] == NAME && p.get("renamedTo").is_none());
    let channel = read("channel", "languid-desktop:latest", None)?;
    ensure!(channel["name"] == "latest" && channel["project"] == project);
    let v = channel["version"]["uri"].as_str().and_then(|u| u.strip_prefix(&uri("version", "languid-desktop:"))).context("foreign release")?;
    if version(v)? <= version(current)? { return Ok(None); }
    let stamp = read("version", &format!("{NAME}:{v}"), Some(&channel["version"]))?;
    ensure!(stamp["project"] == project && stamp["version"] == v);
    let id = stamp["manifest"]["uri"].as_str().and_then(|u| u.strip_prefix(&uri("manifest", ""))).context("foreign manifest")?;
    ensure!(id.len() == 13 && id.as_bytes()[0] <= b'j' && id.bytes().all(|b| b.is_ascii_lowercase() || (b'2'..=b'7').contains(&b)));
    let manifest = read("manifest", id, Some(&stamp["manifest"]))?;
    ensure!(manifest["project"] == project);
    let mut mac = manifest["artifacts"].as_array().context("missing artifacts")?.iter().filter(|a| a["target"]["os"] == "macos");
    let a = mac.next().context("no Mac download")?;
    ensure!(mac.next().is_none(), "ambiguous Mac release");
    let size = usize::try_from(a["size"].as_u64().context("missing size")?)?;
    ensure!(size > 0 && size <= LIMIT);
    let filename = format!("languid-desktop-{v}-macos-arm64.zip");
    let url = format!("https://languid.ai/desktop/files/{filename}");
    let meta = &a["metadata"][0];
    let hex = meta["sha256"].as_str().context("missing digest")?;
    let hash = HEXLOWER.decode(hex.as_bytes())?;
    ensure!(hash.len() == 32);
    let raw = cid(0x55, &hash);
    let sig = meta["signature"].as_str().context("missing signature")?;
    ensure!(a == &json!({"$type":"software.release.defs#httpArtifact", "fileName":filename, "url":url,
        "target":{"os":"macos","architectures":["arm64"]}, "cid":raw, "size":size,
        "metadata":[{"$type":"ai.languid.desktop.signature", "sha256":hex, "signature":sig}]}), "unexpected artifact");
    let message = ["languid-desktop-release-v1", &project, "latest", v, "macos", "arm64", &filename, &url,
                   &size.to_string(), &raw, hex, ""].join("\n");
    signature::UnparsedPublicKey::new(&signature::ED25519, key).verify(message.as_bytes(), &STANDARD.decode(sig)?)
        .map_err(|_| anyhow::anyhow!("bad Desktop release signature"))?;
    Ok(Some(Artifact { version: v.to_owned(), url, size, hash }))
}

#[cfg(test)]
mod tests {
    use super::*;
    // Generated by scripts/desktop-publish.ts (manifestFor + plan) with a disposable test key.
    fn fixture() -> Value { serde_json::from_str(include_str!("../dev/signed-release.json")).unwrap() }
    fn lookup(f: &Value, installed: &str) -> Result<Option<Artifact>> {
        let key = STANDARD.decode(f["key"].as_str().unwrap())?;
        resolve(installed, &key, |kind, _| Ok(f["records"][kind].clone()))
    }
    fn relink(f: &mut Value) {
        let r = &mut f["records"];
        for (kind, next) in [("manifest", "version"), ("version", "channel"), ("channel", "")] {
            let hash = record_cid(&r[kind]["value"]).unwrap();
            r[kind]["cid"] = json!(hash);
            if !next.is_empty() { r[next]["value"][kind]["cid"] = json!(hash); }
        }
    }
    #[test]
    fn changelog_is_part_of_the_version_cid_but_never_a_download_source() {
        let mut f = fixture();
        let r = &mut f["records"];
        // Computed with the Node publisher's DAG-CBOR codec. The signed artifacts don't change.
        r["version"]["value"]["changelog"] = json!("https://tangled.org/cameron.stream/languid/blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/desktop/CHANGELOG.md#1010");
        let version_cid = "bafyreiec36u5iwpbyew7jfcyzeetbikn455obqptgwrdfdnuiramx7wq5i";
        r["version"]["cid"] = json!(version_cid);
        r["channel"]["value"]["version"]["cid"] = json!(version_cid);
        r["channel"]["cid"] = json!("bafyreieh55gztn7vonh2icdnp5tty47brq6xuker6r44egkzu3qal7wonq");
        let release = lookup(&f, "1.0.9").unwrap().unwrap();
        assert_eq!(release.url, "https://languid.ai/desktop/files/languid-desktop-1.0.10-macos-arm64.zip");
        release.verify_bytes(b"test-archive").unwrap();
        f["records"]["version"]["value"]["changelog"] = json!("https://example.org/");
        assert!(lookup(&f, "1.0.9").is_err());
    }
    #[test]
    fn signed_release_and_strict_versions() {
        let f = fixture();
        let release = lookup(&f, "1.0.9").unwrap().unwrap();
        assert_eq!(release.version, "1.0.10");
        release.verify_bytes(b"test-archive").unwrap();
        assert!(release.verify_bytes(b"test-archivE").is_err());
        assert!(release.verify_bytes(b"test").is_err());
        for v in ["1.0.10", "1.1.0", "2.0.0"] { assert!(lookup(&f, v).unwrap().is_none()); }
        for v in ["1.0.09", "0.1.2-rc", "1", "1.0.0.1", "1.0.10000", "1.0.+2"] { assert!(version(v).is_err()); }
    }
    #[test]
    fn refuse_tampering_even_when_the_pds_relinks_every_cid() {
        for (path, bad) in [
            ("/url", json!("https://example.org/another-file")), ("/size", json!(7)),
            ("/cid", json!("bafy")), ("/target/architectures/0", json!("amd64")),
            ("/metadata/0/sha256", json!("0".repeat(64))), ("/metadata/0/signature", json!(STANDARD.encode([0;64]))),
            ("/metadata", json!([])), ("/metadata", json!([{"$type":"unknown"}])),
        ] {
            let mut f = fixture();
            *f["records"]["manifest"]["value"]["artifacts"][0].pointer_mut(path).unwrap() = bad;
            relink(&mut f);
            assert!(lookup(&f, "0.0.1").is_err(), "{path}");
        }
        let mut f = fixture();
        f["key"] = json!(STANDARD.encode([0;32]));
        assert!(lookup(&f, "0.0.1").is_err());
        let mut f = fixture();
        let files = f["records"]["manifest"]["value"]["artifacts"].as_array_mut().unwrap();
        files.push(files[0].clone());
        relink(&mut f);
        assert!(lookup(&f, "0.0.1").is_err());
    }
    #[test]
    fn reject_broken_links_and_foreign_projects() {
        assert!(resolve("0.0.1", &[], |_, _| Ok(json!("invalid"))).is_err());
        let mut f = fixture();
        f["records"]["manifest"]["value"]["artifacts"][1]["size"] = json!(1);
        assert!(lookup(&f, "0.0.1").is_err());
        let mut f = fixture();
        f["records"]["version"]["value"]["project"] = json!("at://another/project/test");
        relink(&mut f);
        assert!(lookup(&f, "0.0.1").is_err());
        let mut f = fixture();
        f["records"]["version"]["uri"] = json!("at://another/version/test");
        assert!(lookup(&f, "0.0.1").is_err());
    }
    #[test]
    #[ignore = "checks the public channel and real Mac download after publish"]
    fn live_signed_mac_release() {
        let artifact = latest("0.0.0").unwrap().unwrap();
        assert_eq!(artifact.version, env!("CARGO_PKG_VERSION"));
        let bytes = artifact.download().unwrap();
        assert!(bytes.starts_with(b"PK"));
        assert!(latest(&artifact.version).unwrap().is_none());
    }
}
