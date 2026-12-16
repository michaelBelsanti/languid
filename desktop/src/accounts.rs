//! The first login for this service is the last one used. Keep the whole list
//! in the existing system keychain item so a switch needs just one write.
use crate::api::Login;
use anyhow::Result;

pub(super) struct Accounts {
    service: String,
    logins: Vec<Login>,
    storage: Storage,
}

enum Storage {
    Keychain(keyring::Entry),
    Unavailable,
    Developer,
    #[cfg(any(test, feature = "mock-smoke"))]
    Memory,
}

fn decode(value: &str) -> Result<Vec<Login>> {
    #[derive(serde::Deserialize)]
    #[serde(untagged)]
    enum Saved { Many(Vec<Login>), Legacy(Login) }
    Ok(match serde_json::from_str(value)? {
        Saved::Many(all) => all,
        Saved::Legacy(one) => vec![one],
    })
}

fn read() -> Result<(keyring::Entry, Vec<Login>)> {
    let entry = keyring::Entry::new("ai.languid.desktop", "login")?;
    let logins = match entry.get_password() {
        Ok(data) => decode(&data)?,
        Err(keyring::Error::NoEntry) => Vec::new(),
        Err(e) => return Err(e.into()),
    };
    Ok((entry, logins))
}

impl Accounts {
    pub fn load(service: &str) -> Self {
        if let (Ok(_), Ok(token)) = (std::env::var("LANGUID_URL"), std::env::var("LANGUID_API_KEY")) {
            let login = Login { url: service.into(), token, did: String::new(), handle: String::new(), expires_at: String::new() };
            return Self { service: service.into(), logins: vec![login], storage: Storage::Developer };
        }
        // A locked, unreadable or newer keychain must never be treated as an empty writable one.
        let (storage, logins) = match read() {
            Ok((entry, data)) => (Storage::Keychain(entry), data),
            Err(_) => (Storage::Unavailable, Vec::new()),
        };
        Self { service: service.into(), logins, storage }
    }

    pub fn developer(&self) -> bool { matches!(self.storage, Storage::Developer) }

    #[cfg(feature = "mock-smoke")]
    pub fn mock_browser(&mut self) {
        assert!(self.developer());
        self.storage = Storage::Memory;
    }

    pub fn here(&self) -> impl Iterator<Item = &Login> {
        self.logins.iter().filter(|l| l.url.trim_end_matches('/') == self.service)
    }

    // Only after session.get has confirmed the identity. Handles can change or be reused.
    pub fn select(&mut self, login: &Login) -> bool {
        assert_eq!(login.url.trim_end_matches('/'), self.service);
        assert!(!login.did.is_empty());
        if self.here().next() == Some(login) { return true; }
        self.logins.retain(|l| l.url.trim_end_matches('/') != self.service ||
            (l.did != login.did && l.token != login.token));
        self.logins.insert(0, login.clone());
        self.save()
    }

    // A late 401 for a replaced token must not sign out a renewed login.
    pub fn forget(&mut self, login: &Login) -> bool {
        let length = self.logins.len();
        self.logins.retain(|l| l.url != login.url || l.token != login.token);
        length == self.logins.len() || self.save()
    }

    fn save(&self) -> bool {
        match &self.storage {
            Storage::Developer => true,
            #[cfg(any(test, feature = "mock-smoke"))]
            Storage::Memory => true,
            Storage::Unavailable => false,
            Storage::Keychain(entry) if self.logins.is_empty() => {
                matches!(entry.delete_credential(), Ok(()) | Err(keyring::Error::NoEntry))
            }
            Storage::Keychain(entry) => serde_json::to_string(&self.logins).is_ok_and(|s| entry.set_password(&s).is_ok()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const OLD: &str = r#"{"url":"https://one.test","token":"old","handle":"old.test","expiresAt":"soon"}"#;
    fn accounts() -> Accounts {
        Accounts { service: "https://one.test".into(), logins: decode(OLD).unwrap(), storage: Storage::Memory }
    }

    #[test]
    fn upgrade_rename_reuse_handle_restart_and_sign_out_one() {
        let mut a = accounts();
        let mut first = a.here().next().unwrap().clone();
        assert!(first.did.is_empty());
        first.did = "did:plc:a".into();
        assert!(a.select(&first));
        assert_eq!(a.here().count(), 1);
        let second = Login { did: "did:plc:b".into(), token: "other".into(), ..first.clone() };
        a.select(&second);
        a.select(&first);
        let renamed = Login { handle: "new.test".into(), token: "renewed".into(), ..first.clone() };
        a.select(&renamed);
        a.forget(&first);
        a.logins = decode(&serde_json::to_string(&a.logins).unwrap()).unwrap();
        assert!(a.here().eq([&renamed, &second]));
        a.forget(&renamed);
        assert!(a.here().eq([&second]));
        a.forget(&second);
        assert!(a.here().next().is_none());
    }

    #[test]
    fn service_boundary_even_with_same_did_and_token() {
        let mut a = accounts();
        let one = Login { did: "did:web:example.test".into(), ..a.logins[0].clone() };
        a.select(&one);
        a.service = "https://two.test".into();
        assert!(a.here().next().is_none());
        let two = Login { url: a.service.clone(), ..one.clone() };
        a.select(&two);
        assert!(a.here().eq([&two]));
        a.forget(&two);
        a.service = one.url.clone();
        assert!(a.here().eq([&one]));
    }

    #[test]
    fn unreadable_store_stays_read_only_and_memory_switching_still_works() {
        assert!(decode("{\"newFormat\":true}").is_err());
        let mut a = accounts();
        a.storage = Storage::Unavailable;
        let login = Login { did: "did:plc:a".into(), ..a.logins[0].clone() };
        assert!(!a.select(&login));
        assert!(a.here().eq([&login]));
        assert!(!a.forget(&login));
        assert_eq!(a.here().count(), 0);
    }
}
