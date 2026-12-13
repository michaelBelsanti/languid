//! Ephemeral, per-pane state. Never persist message text or images to disk.
use gpui::{Image, ScrollHandle, px};
use std::{collections::HashMap, sync::Arc};

#[derive(Clone, Debug, Hash, PartialEq, Eq)]
pub struct Address(pub String, pub Option<String>);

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
    pub failure: Option<String>,
}

#[derive(Default)]
pub struct Workspace {
    pub bound: Option<Address>,
    pub drafts: HashMap<Address, Draft>,
    pub outbox: HashMap<Address, Delivery>,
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

    // Only one request per destination at a time. A timeout can mean the
    // service accepted the message; retries must carry exactly the same ID.
    pub fn submit(&mut self, key: Address, draft: Draft) -> Option<Delivery> {
        if self.outbox.contains_key(&key) { return None; }
        let d = Delivery { id: uuid::Uuid::new_v4().to_string(), draft, failure: None };
        self.outbox.insert(key, d.clone());
        Some(d)
    }

    pub fn retry(&mut self, key: &Address) -> Option<Delivery> {
        let d = self.outbox.get_mut(key)?;
        d.failure.take()?;
        Some(d.clone())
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

    #[test]
    fn drafts_never_cross_agents_or_new_threads() {
        let mut w = Workspace::default();
        let a = Address("a".into(), Some("1".into()));
        let b = Address("b".into(), Some("1".into()));
        let new = Address("a".into(), None);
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
        let key = Address("a".into(), None);
        let image = Arc::new(Image::from_bytes(gpui::ImageFormat::Png, vec![1,2,3]));
        w.switch(Some(key.clone()), Draft::default());
        w.switch(None, Draft { images: vec![image.clone()], ..Default::default() });
        assert!(Arc::ptr_eq(&w.switch(Some(key), Draft::default()).images[0], &image));
    }

    #[test]
    fn retries_are_identical_and_in_flight_sends_are_exclusive_per_thread() {
        let mut w = Workspace::default();
        let a = Address("a".into(), None);
        let b = Address("a".into(), Some("2".into()));
        let first = w.submit(a.clone(), draft("first")).unwrap();
        assert!(w.submit(a.clone(), draft("extra")).is_none());
        assert!(w.retry(&a).is_none());
        let other = w.submit(b, draft("other")).unwrap();
        assert_ne!(first.id, other.id);
        w.outbox.get_mut(&a).unwrap().failure = Some("timeout".into());
        let again = w.retry(&a).unwrap();
        assert_eq!(first.id, again.id);
        assert_eq!(again.draft.text, "first");
        assert!(w.retry(&a).is_none());
    }
}
