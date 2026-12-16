//! One window, one set of credentials per service, one GPUI entity tree per
//! signed-in account. Never retarget a chat entity to a different identity:
//! late replies, queued messages and split panes keep their original client.
use super::*;
use accounts::Accounts;
use api::{Login, Session};
use std::collections::HashMap;
use std::sync::Arc;

pub(super) enum AccountAction {
    Add,
    Cancel,
    Switch(String),
    Verified(Session),
    Ended(Login),
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    Updates,
}
impl gpui::EventEmitter<AccountAction> for Languid {}

pub(super) struct Desktop {
    pub active: Entity<Languid>,
    parked: HashMap<String, Entity<Languid>>,
    pub service: String,
    pub accounts: Accounts,
    returning: Option<String>,
    pub app_update: Option<api::Update>,
    pub notice: Option<&'static str>,
    pictures: HashMap<String, Option<Arc<gpui::RenderImage>>>,
}

impl Desktop {
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let service = std::env::var("LANGUID_URL").unwrap_or_else(|_| api::DEFAULT_SERVICE.into())
            .trim_end_matches('/').to_owned();
        let accounts = Accounts::load(&service);
        let initial = accounts.here().next().cloned();
        let active = Self::pane(&service, window, cx);
        let mut desktop = Self { active, parked: HashMap::new(), service, accounts, returning: None, app_update: None, notice: None, pictures: HashMap::new() };
        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        updater::start(&desktop, cx);
        if let Some(login) = initial { desktop.connect(login, cx); }
        desktop.focus(window, cx);
        desktop
    }

    fn pane(service: &str, window: &mut Window, cx: &mut Context<Self>) -> Entity<Languid> {
        let desktop = cx.weak_entity();
        let pane = cx.new(|cx| {
            let mut view = Languid::blank(window, cx);
            view.service = service.into();
            view.desktop = Some(desktop);
            view
        });
        cx.subscribe_in(&pane, window, Self::action).detach();
        pane
    }

    fn focus(&self, window: &mut Window, cx: &mut Context<Self>) {
        cx.global_mut::<markdown::Selection>().clear();
        let pane = self.active.read(cx);
        let focus = if pane.verified && matches!(pane.view, View::Home | View::Chat) {
            pane.composer.focus_handle(cx)
        } else { pane.focus.clone() };
        window.focus(&focus, cx);
        cx.notify();
    }

    fn park(&mut self, cx: &mut Context<Self>) {
        let did = self.active.update(cx, |v, cx| {
            v.poller = None;
            if !v.verified { return None; }
            v.suspend(cx);
            if let Some(side) = &v.side { side.update(cx, Languid::suspend); }
            Some(v.client.as_ref()?.login.did.clone())
        });
        self.returning = did.clone();
        if let Some(did) = did { self.parked.insert(did, self.active.clone()); }
    }

    fn connect(&mut self, login: Login, cx: &mut Context<Self>) {
        self.active.update(cx, |v, cx| {
            v.client = Some(Client::new(login));
            v.load_session(cx);
        });
    }

    fn action(&mut self, from: &Entity<Languid>, action: &AccountAction, window: &mut Window, cx: &mut Context<Self>) {
        // A pending send can finish with a 401 while its account is parked.
        if let AccountAction::Ended(login) = action {
            if from != &self.active && self.parked.get(&login.did) != Some(from) { return; }
            self.parked.remove(&login.did);
            self.pictures.remove(&login.did);
            if !self.accounts.forget(login) {
                self.notice = Some("Signed out here. Your computer couldn’t remove the saved sign-in. Check your keychain before reopening Desktop.");
            }
            if from == &self.active {
                let error = from.read(cx).sign_in.error.clone();
                self.active = Self::pane(&self.service, window, cx);
                self.active.update(cx, |v, _| v.sign_in.error = error);
                self.focus(window, cx);
            }
            cx.notify();
            return;
        }
        if from != &self.active { return; }
        match action {
            AccountAction::Add if !self.accounts.developer() => {
                self.park(cx);
                self.active = Self::pane(&self.service, window, cx);
                self.active.update(cx, Languid::start_sign_in);
            }
            AccountAction::Cancel if !from.read(cx).verified => {
                let previous = self.accounts.here().find(|l| self.returning.as_ref() == Some(&l.did) && self.parked.contains_key(&l.did)).cloned();
                self.park(cx);
                if let Some(login) = previous {
                    self.active = self.parked.remove(&login.did).unwrap();
                    self.resume(&login, cx);
                } else {
                    self.active = Self::pane(&self.service, window, cx);
                }
            }
            AccountAction::Switch(did) => {
                let Some(login) = self.accounts.here().find(|l| &l.did == did).cloned() else { return };
                if self.active.read(cx).verified && self.active.read(cx).client.as_ref().is_some_and(|c| c.login.did == *did) { return; }
                self.park(cx);
                if let Some(pane) = self.parked.remove(did) {
                    self.active = pane;
                    self.resume(&login, cx);
                } else {
                    self.active = Self::pane(&self.service, window, cx);
                    self.connect(login, cx);
                }
            }
            AccountAction::Verified(s) => {
                let Some(mut client) = from.read(cx).client.clone() else { return };
                client.login.did = s.did.clone();
                if !s.handle.is_empty() { client.login.handle = s.handle.clone(); }
                if let Some(pane) = self.parked.remove(&s.did) {
                    // The browser may have approved an account that's already here.
                    // Refresh its credentials without replacing its drafts.
                    self.active = pane;
                    self.resume(&client.login, cx);
                } else {
                    self.remember(&client.login);
                    self.active.update(cx, |v, cx| {
                        v.verified = true;
                        v.handle = client.login.handle.clone();
                        v.client = Some(client);
                        v.loading = false;
                        v.offline = false;
                        v.rail_labels = preferences::get("railLabels").and_then(|v| v.as_bool()).unwrap_or(false);
                        let wanted = std::env::var("LANGUID_AGENT").ok();
                        v.agent = wanted.filter(|a| s.agents.contains(a)).or_else(|| s.agents.first().cloned());
                        v.agents = s.agents.clone();
                        v.agent_handles = s.agent_handles.clone();
                        v.agent_labels = s.agent_labels.clone();
                        v.watch_approvals(cx);
                        v.load_modes(cx);
                        v.load_picker(cx);
                        v.load_threads(true, cx);
                    });
                }
                self.check_update(cx);
                self.load_faces(cx);
            }
            #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
            AccountAction::Updates => return updater::toggle(self, cx),
            _ => return,
        }
        self.focus(window, cx);
    }

    fn remember(&mut self, login: &Login) {
        self.returning = None;
        if !self.accounts.select(login) {
            self.notice = Some("Your computer couldn’t save this change. Check your keychain before you quit.");
        }
    }

    fn resume(&mut self, login: &Login, cx: &mut Context<Self>) {
        self.remember(login);
        self.active.update(cx, |v, cx| {
            v.resume(login, cx);
            v.rail_labels = preferences::get("railLabels").and_then(|v| v.as_bool()).unwrap_or(false);
            if let Some(side) = &v.side { side.update(cx, |pane, cx| pane.resume(login, cx)); }
            v.watch_approvals(cx);
        });
    }

    pub fn face(&self, login: &Login, size: f32, t: Theme) -> gpui::Div {
        let circle = div().size(px(size)).rounded_full().overflow_hidden().flex_none().bg(t.tint2);
        match self.pictures.get(&login.did).and_then(|p| p.clone()) {
            Some(image) => circle.child(gpui::img(image).size_full().rounded_full().object_fit(gpui::ObjectFit::Cover)),
            None => circle.flex().items_center().justify_center().text_color(t.muted).text_size(px(T_XS))
                .child(login.handle.chars().next().unwrap_or('A').to_uppercase().to_string()),
        }
    }

    fn load_faces(&mut self, cx: &mut Context<Self>) {
        for login in self.accounts.here() {
            let did = login.did.clone();
            if self.pictures.contains_key(&did) { continue; }
            self.pictures.insert(did.clone(), None);
            let url = format!("{}/avatar/{did}", self.service);
            cx.spawn(async move |this, cx| {
                let image = cx.background_executor().spawn(async move { bluesky::account_picture(&url) }).await;
                let _ = this.update(cx, |this, cx| {
                    if let Some(slot) = this.pictures.get_mut(&did) {
                        *slot = image;
                        this.active.update(cx, |_, cx| cx.notify());
                    }
                });
            }).detach();
        }
    }
}

impl Render for Desktop {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = theme(cx);
        div().size_full().flex().flex_col().bg(t.bg)
            .when_some(self.notice, |d, text| d.child(div().flex().items_center().justify_center().gap(px(S3))
                .pt(px(S5)).pb(px(S2)).px(px(S5)).text_size(px(T_SM)).font_family(SANS).text_color(t.red).child(text)
                .child(quiet_id("dismiss-notice".into(), "Dismiss", t).on_click(cx.listener(|this, _, _, cx| {
                    this.notice = None;
                    cx.notify();
                })))))
            .child(div().min_h_0().flex_1().child(self.active.clone()))
    }
}

impl Languid {
    fn suspend(&mut self, cx: &mut Context<Self>) {
        self.parked = true;
        self.voice = voice::Voice::Idle;
        self.account_open = false;
        self.rex.expanded = false;
        self.menu = None;
        self.clear_palette();
        self.poller = None;
        self.live = None;
        self.approvals_poll = None;
        self.inbox_seq += 1;
        self.dismiss_approvals(cx);
        cx.notify(); // Dismiss Quick Ask, retaining this account's private draft.
    }

    fn resume(&mut self, login: &Login, cx: &mut Context<Self>) {
        self.parked = false;
        self.handle = login.handle.clone();
        if self.client.as_ref().is_none_or(|c| c.login != *login) {
            self.client = Some(Client::new(login.clone()));
        }
        self.reload_items(cx);
        cx.notify();
    }

    pub(super) fn desktop<'a>(&self, cx: &'a App) -> &'a Desktop {
        self.desktop.as_ref().unwrap().upgrade().unwrap().read(cx)
    }

    pub(super) fn can_return(&self, cx: &App) -> bool {
        let desktop = self.desktop(cx);
        !self.verified && desktop.returning.as_ref().is_some_and(|did| desktop.parked.contains_key(did))
    }

    pub(super) fn account_rows(&self, t: Theme, cx: &Context<Self>) -> Vec<gpui::AnyElement> {
        let desktop = self.desktop(cx);
        desktop.accounts.here().filter(|l| !l.did.is_empty()).enumerate().map(|(index, login)| {
            let did = login.did.clone();
            let current = self.verified && self.client.as_ref().is_some_and(|c| c.login.did == did);
            let handle = if login.handle.is_empty() { "Account".to_string() } else { login.handle.clone() };
            let avatar = desktop.face(login, 24., t);
            div().id(("account-row", index)).flex().items_center().gap(px(S3)).h(px(40.)).flex_none()
                .px(px(S3)).rounded(px(R_BLOCK)).text_color(t.fg).text_size(px(T_SM))
                .child(avatar).child(div().flex_1().min_w_0().truncate().child(handle))
                .when(current, |d| d.child(svg().path("copied.svg").size(px(16.)).text_color(t.fg)))
                .when(!current, |d| d.cursor_pointer().hover(move |s| s.bg(t.tint2))
                    .on_click(cx.listener(move |_, _, _, cx| cx.emit(AccountAction::Switch(did.clone())))))
                .into_any_element()
        }).collect()
    }
}
