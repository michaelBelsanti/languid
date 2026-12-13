//! A dictation belongs to one visible composer. Dropping Voice disconnects
//! the recorder and cancels the task that could edit the field.
use super::*;
mod capture;
use std::sync::mpsc;

#[derive(Default)]
pub(super) enum Voice {
    #[default]
    Idle,
    Active { listening: bool, finish: mpsc::Sender<()>, _job: Task<()> },
    Transcribing { _job: Task<()> },
    Error(String),
}

impl Voice {
    pub(super) fn active(&self) -> bool { matches!(self, Self::Active { .. } | Self::Transcribing { .. }) }
    pub(super) fn listening(&self) -> bool { matches!(self, Self::Active { listening: true, .. }) }
}

impl Languid {
    pub(super) fn cancel_voice(&mut self, cx: &mut Context<Self>) {
        self.voice = Voice::Idle;
        cx.notify();
    }

    pub(super) fn dictate(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.voice.active() || self.workspace.bound.is_none() || self.client.is_none() { return; }
        if self.peer().and_then(|p| p.upgrade()).is_some_and(|p| matches!(p.read(cx).voice, Voice::Active { .. })) {
            self.voice = Voice::Error("Finish dictating in the other pane first.".into());
            cx.notify();
            return;
        }
        window.focus(&self.composer.focus_handle(cx), cx);
        let (finish, events) = capture::start();
        let job = cx.spawn_in(window, async move |this, cx| {
            while let Ok(result) = events.recv().await {
                let done = this.update_in(cx, |this, window, cx| {
                    match result {
                        Ok(capture::Event::Listening) => {
                            if let Voice::Active { listening, .. } = &mut this.voice { *listening = true; }
                            cx.notify();
                            return false;
                        }
                        Ok(capture::Event::Audio(wav, seconds)) => this.transcribe(wav, seconds, window, cx),
                        Err(e) => this.voice = Voice::Error(e.to_string()),
                    }
                    cx.notify();
                    true
                }).unwrap_or(true);
                if done { break; }
            }
        });
        self.voice = Voice::Active { listening: false, finish, _job: job };
        cx.notify();
    }

    pub(super) fn finish_voice(&self) {
        if let Voice::Active { listening: true, finish, .. } = &self.voice { let _ = finish.send(()); }
    }

    fn transcribe(&mut self, wav: Vec<u8>, seconds: u32, window: &mut Window, cx: &mut Context<Self>) {
        let (Some(client), Some(target)) = (self.client.clone(), self.workspace.bound.clone()) else { return };
        let before = self.composer.read(cx).text();
        let task = cx.background_executor().spawn(async move { client.transcribe(&target.0, &wav, seconds) });
        let job = cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, window, cx| {
                this.voice = Voice::Idle;
                match result {
                    Ok(text) => this.composer.update(cx, |field, cx| field.insert_dictation(&before, &text, window, cx)),
                    Err(e) if api::is_unauthorized(&e) => this.fail(e, cx),
                    Err(e) => this.voice = Voice::Error(e.to_string()),
                }
                cx.notify();
            });
        });
        self.voice = Voice::Transcribing { _job: job };
    }

    pub(super) fn voice_note(&self, t: Theme, cx: &mut Context<Self>) -> Option<gpui::Div> {
        let (note, action, color) = match &self.voice {
            Voice::Idle => return None,
            Voice::Active { listening: false, .. } => ("Starting microphone…", "Cancel", t.muted),
            Voice::Active { listening: true, .. } => ("Listening…", "Cancel", t.muted),
            Voice::Transcribing { .. } => ("Transcribing…", "Dismiss", t.muted),
            Voice::Error(e) => (e.as_str(), "Dismiss", t.red),
        };
        Some(div().w_full().max_w(px(640.)).flex().items_center().gap(px(S2))
            .child(div().flex_1().min_w_0().text_color(color).text_size(px(T_SM)).child(note.to_owned()))
            .child(quiet_id("cancel-voice".into(), action, t).on_click(cx.listener(|this, _, _, cx| this.cancel_voice(cx)))))
    }
}
