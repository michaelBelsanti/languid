//! Ephemeral, per-pane state. Never persist message text or images to disk.
use gpui::{Image, ScrollHandle, px};
use std::{collections::{HashMap, VecDeque}, sync::Arc};

#[derive(Clone, Debug, Hash, PartialEq, Eq)]
pub struct Address(pub String, pub Target);

#[derive(Clone, Debug, Hash, PartialEq, Eq)]
pub enum Target {
    // Home and a blank New thread share draft zero. Each first send gets its
    // own local address until the service assigns the real thread key.
    New(u64),
    Thread(String),
}

impl Target {
    pub fn thread(&self) -> Option<&str> {
        match self { Self::Thread(key) => Some(key), Self::New(_) => None }
    }
}

#[derive(Default, Clone)]
pub struct Draft {
    pub text: String,
    pub images: Vec<Arc<Image>>,
}

impl Draft {
    pub fn empty(&self) -> bool {
        self.text.is_empty() && self.images.is_empty()
    }
}

#[derive(Clone)]
pub struct Delivery {
    pub id: String,
    pub draft: Draft,
}

pub struct Queue {
    pub head: Delivery,
    pub failure: Option<String>,
    pub waiting: VecDeque<Delivery>,
}

impl Queue {
    pub fn status(&self) -> String {
        if self.failure.is_some() { "Retry".into() }
        else if self.waiting.is_empty() { "Sending…".into() }
        else { format!("{} queued", self.waiting.len()) }
    }
}

#[derive(Default)]
pub struct Workspace {
    pub bound: Option<Address>,
    pub local: u64,
    next_local: u64,
    pub drafts: HashMap<Address, Draft>,
    pub outbox: HashMap<Address, Queue>,
    pub positions: HashMap<Address, ScrollHandle>,
    pub last: HashMap<String, String>,
}

impl Workspace {
    pub fn switch(&mut self, next: Option<Address>, draft: Draft) -> Draft {
        if let Some(old) = self.bound.take() {
            if !draft.empty() {
                self.drafts.insert(old, draft);
            }
        }
        self.bound = next;
        self.bound.as_ref().and_then(|k| self.drafts.remove(k)).unwrap_or_default()
    }

    pub fn begin(&mut self, mut key: Address) -> Address {
        if key.1 == Target::New(0) {
            self.next_local += 1;
            self.local = self.next_local;
            key.1 = Target::New(self.local);
            self.bound = Some(key.clone());
        }
        key
    }

    // Only the head has been sent. A lost receipt stalls its own queue, never
    // other threads. Keep the exact draft (including image bytes) and ID.
    pub fn submit(&mut self, key: Address, draft: Draft) -> Option<Delivery> {
        let delivery = Delivery { id: uuid::Uuid::new_v4().to_string(), draft };
        if let Some(q) = self.outbox.get_mut(&key) {
            q.waiting.push_back(delivery);
            return None;
        }
        self.outbox.insert(key, Queue { head: delivery.clone(), failure: None, waiting: VecDeque::new() });
        Some(delivery)
    }

    pub fn retry(&mut self, key: &Address, id: &str) -> Option<Delivery> {
        let q = self.outbox.get_mut(key).filter(|q| q.head.id == id)?;
        q.failure.take()?;
        Some(q.head.clone())
    }

    // Check the ID again at click time. Never offer to cancel a message once
    // it has left this computer, even if its old Cancel button is still drawn.
    pub fn cancel(&mut self, key: &Address, id: &str) -> Option<Draft> {
        let q = self.outbox.get_mut(key)?;
        let index = q.waiting.iter().position(|d| d.id == id)?;
        q.waiting.remove(index).map(|d| d.draft)
    }

    pub fn edit_failed(&mut self, key: &Address, id: &str) -> Option<Draft> {
        let q = self.outbox.get(key)?;
        if q.head.id != id || q.failure.is_none() || !q.waiting.is_empty() { return None; }
        self.outbox.remove(key).map(|q| q.head.draft)
    }

    // Either the POST receipt or the same ID in saved history can confirm a
    // send. Whichever arrives second is stale and must not advance another row.
    pub fn confirm(&mut self, key: &Address, id: &str, saved: &Address) -> Option<(Delivery, Option<Delivery>)> {
        if self.outbox.get(key)?.head.id != id || key.0 != saved.0 || (key != saved && key.1.thread().is_some()) { return None; }
        let Queue { head, mut waiting, .. } = self.outbox.remove(key)?;
        if key != saved {
            if self.bound.as_ref() == Some(key) { self.bound = Some(saved.clone()); }
            if let Some(draft) = self.drafts.remove(key) {
                if self.bound.as_ref() == Some(saved) || self.drafts.contains_key(saved) {
                    // The thread was opened from the sidebar before its receipt.
                    // Keep both drafts reachable from their original views.
                    self.drafts.insert(key.clone(), draft);
                } else { self.drafts.insert(saved.clone(), draft); }
            }
            if let Some(q) = self.outbox.get_mut(saved) {
                // Follow-ups typed before the first receipt predate messages
                // typed after opening the server's copy in the sidebar.
                waiting.append(&mut q.waiting);
                q.waiting = std::mem::take(&mut waiting);
            }
        }
        let next = waiting.pop_front();
        if let Some(send) = &next {
            self.outbox.insert(saved.clone(), Queue { head: send.clone(), failure: None, waiting });
        }
        Some((head, next))
    }
}

pub fn following(scroll: &ScrollHandle) -> bool {
    // GPUI stores the translation (negative), but reports a positive maximum.
    scroll.max_offset().y + scroll.offset().y <= px(24.)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn draft(s: &str) -> Draft { Draft { text: s.into(), ..Default::default() } }
    fn thread(agent: &str) -> Address { Address(agent.into(), Target::Thread("1".into())) }
    fn new() -> Address { Address("a".into(), Target::New(0)) }

    #[test]
    fn drafts_never_cross_agents_or_new_threads() {
        let mut w = Workspace::default();
        let (a, b, new) = (thread("a"), thread("b"), new());
        w.switch(Some(a.clone()), Draft::default());
        assert!(w.switch(Some(b.clone()), draft("one")).empty());
        assert!(w.switch(Some(new.clone()), draft("two")).empty());
        assert_eq!(w.switch(Some(a.clone()), draft("three")).text, "one");
        assert_eq!(w.switch(Some(new), Draft::default()).text, "three");
        assert_eq!(w.switch(Some(b), Draft::default()).text, "two");
        assert!(w.switch(Some(a), Draft::default()).empty());
    }

    #[test]
    fn image_only_draft_survives_navigation() {
        let mut w = Workspace::default();
        let key = new();
        let image = Arc::new(Image::from_bytes(gpui::ImageFormat::Png, vec![1,2,3]));
        w.switch(Some(key.clone()), Draft::default());
        w.switch(None, Draft { images: vec![image.clone()], ..Default::default() });
        assert!(Arc::ptr_eq(&w.switch(Some(key), Draft::default()).images[0], &image));
    }

    #[test]
    fn retries_hold_followups_and_only_the_current_receipt_releases_one() {
        let mut w = Workspace::default();
        let (a, b) = (thread("a"), thread("b"));
        let first = w.submit(a.clone(), draft("first")).unwrap();
        assert!(w.submit(a.clone(), draft("second")).is_none());
        assert!(w.retry(&a, &first.id).is_none());
        let other = w.submit(b.clone(), draft("other")).unwrap();
        assert!(w.confirm(&a, &other.id, &a).is_none());
        w.outbox.get_mut(&a).unwrap().failure = Some("timeout".into());
        assert!(w.submit(a.clone(), draft("third")).is_none());
        assert!(w.cancel(&a, &first.id).is_none());
        let again = w.retry(&a, &first.id).unwrap();
        assert_eq!(first.id, again.id);
        assert_eq!(again.draft.text, "first");
        assert!(w.retry(&a, &first.id).is_none());
        let second = w.confirm(&a, &first.id, &a).unwrap().1.unwrap();
        assert_eq!(second.draft.text, "second");
        assert!(w.confirm(&a, &first.id, &a).is_none());
        assert!(w.cancel(&a, &second.id).is_none());
        let third = w.confirm(&a, &second.id, &a).unwrap().1.unwrap();
        assert_eq!(third.draft.text, "third");
        assert!(w.confirm(&a, &third.id, &a).unwrap().1.is_none());
        assert_eq!(w.outbox[&b].head.id, other.id);
    }

    #[test]
    fn a_late_cancel_cannot_discard_a_failed_message_or_another_threads_queue() {
        let mut w = Workspace::default();
        let key = thread("a");
        let first = w.submit(key.clone(), draft("one")).unwrap();
        w.submit(key.clone(), draft("two"));
        assert!(w.confirm(&key, &first.id, &thread("b")).is_none());
        let next = w.confirm(&key, &first.id, &key).unwrap().1.unwrap();
        w.outbox.get_mut(&key).unwrap().failure = Some("offline".into());
        assert!(w.cancel(&key, &next.id).is_none());
        assert_eq!(w.edit_failed(&key, &next.id).unwrap().text, "two");
        assert!(w.outbox.is_empty());
    }

    #[test]
    fn separate_new_threads_keep_queued_images_and_background_drafts() {
        let mut w = Workspace::default();
        let a = w.begin(new());
        let first = w.submit(a.clone(), draft("first")).unwrap();
        w.submit(a.clone(), draft("cancel"));
        let cancel = w.outbox[&a].waiting[0].id.clone();
        let image = Arc::new(Image::from_bytes(gpui::ImageFormat::Png, vec![1,2,3]));
        w.submit(a.clone(), Draft { images: vec![image.clone()], ..Default::default() });
        assert_eq!(w.cancel(&a, &cancel).unwrap().text, "cancel");
        w.switch(Some(new()), draft("unfinished"));
        let b = w.begin(new());
        let other = w.submit(b.clone(), draft("different")).unwrap();
        let saved = thread("a");
        let next = w.confirm(&a, &first.id, &saved).unwrap().1.unwrap();
        assert!(Arc::ptr_eq(&next.draft.images[0], &image));
        assert_eq!(w.outbox[&saved].head.id, next.id);
        assert_eq!(w.bound.as_ref(), Some(&b));
        assert_eq!(w.outbox[&b].head.id, other.id);
        assert_eq!(w.switch(Some(saved), Draft::default()).text, "unfinished");
    }
}
