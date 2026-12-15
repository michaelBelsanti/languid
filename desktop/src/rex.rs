//! Owner actions for the open chat. No terminal data or commands pass through Desktop.
use super::*;

#[derive(Default)]
pub(super) struct Rex {
    pub(super) jobs: Vec<api::RexJob>,
    pub(super) expanded: bool,
    opening: Option<String>,
    pub(super) notice: Option<Result<String, String>>,
}

impl Rex {
    pub(super) fn update(&mut self, jobs: Vec<api::RexJob>) {
        self.expanded &= jobs.len() > 1;
        self.jobs = jobs;
    }
}

fn failure(e: &anyhow::Error) -> String {
    match e.downcast_ref::<api::Refused>() {
        Some(r) if r.status < 500 && !r.message.trim().is_empty() => r.message.clone(),
        _ => "Couldn’t confirm the job opened. Check Rex.".into(),
    }
}

impl Languid {
    pub(super) fn open_rex(&mut self, job: &str, cx: &mut Context<Self>) {
        let (Some(client), Some(agent), Some(thread)) =
            (self.client.clone(), self.agent.clone(), self.thread.clone())
        else {
            return;
        };
        if self.view != View::Chat || self.rex.opening.is_some() {
            return;
        }
        let Some(job) = self.rex.jobs.iter().find(|j| j.job == job).cloned() else {
            return;
        };
        self.rex.opening = Some(job.job.clone());
        self.rex.notice = None;
        cx.notify();
        let scope = (self.session_epoch, self.fresh_gen);
        let request = cx
            .background_executor()
            .spawn(async move { client.open_rex(&agent, &thread, &job) });
        cx.spawn(async move |this, cx| {
            let result = request.await;
            let _ = this.update(cx, |this, cx| {
                // History may refresh mid-request, but a new chat (even A → B → A)
                // or a new sign-in must never inherit the old session directions.
                if (this.session_epoch, this.fresh_gen) != scope {
                    return;
                }
                this.rex.opening = None;
                if this.find.is_none() && following(&this.scroll) {
                    this.scroll.scroll_to_bottom();
                }
                this.rex.notice = Some(match result {
                    Ok(message) => Ok(message),
                    Err(e) if api::is_unauthorized(&e) => return this.fail(e, cx),
                    Err(e) => Err(failure(&e)),
                });
                cx.notify();
            });
        })
        .detach();
    }

    pub(super) fn rex_jobs(&self, t: Theme, cx: &mut Context<Self>) -> Option<gpui::Div> {
        let count = self.rex.jobs.len();
        if count == 0 {
            return None;
        }
        let expanded = self.rex.expanded;
        let mut rows = div().flex().flex_col().min_w_0();
        for j in self.rex.jobs.iter().take(if expanded { count } else { 1 }) {
            let job = j.job.clone();
            let mode = if j.interactive {
                "Interactive"
            } else {
                "Log only"
            };
            let state = if j.running { "Running" } else { "Finished" };
            let mut meta = format!("{} · {mode} · {state}", j.computer);
            if self.rex.jobs.iter().any(|other| {
                other.job != j.job && other.computer == j.computer && other.label == j.label
            }) {
                meta.push_str(" · ");
                meta.push_str(&job);
            }
            let action = if self.rex.opening.as_ref() == Some(&job) {
                "Opening…"
            } else {
                "Open in Rex"
            };
            let busy = self.rex.opening.is_some();
            let title = div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .overflow_hidden()
                .child(
                    div()
                        .text_size(px(T_SM))
                        .text_color(t.ink2)
                        .child(j.label.clone()),
                )
                .child(div().text_size(px(T_XS)).text_color(t.muted).child(meta));
            rows = rows.child(
                div()
                    .id(format!("rex-{}", j.job))
                    .flex()
                    .items_center()
                    .gap(px(S3))
                    .py(px(S2))
                    .border_t_1()
                    .border_color(t.hair)
                    .child(title)
                    .child(
                        outline("open-rex", action, t)
                            .flex_none()
                            .when(busy, |b| b.opacity(0.5).cursor_default())
                            .when(!busy, |b| {
                                b.on_click(cx.listener(
                                    move |this, event: &gpui::ClickEvent, _, cx| {
                                        if event.click_count() <= 1 {
                                            this.open_rex(&job, cx);
                                        }
                                    },
                                ))
                            }),
                    ),
            );
        }
        if count > 1 {
            let label = if expanded {
                "Show fewer jobs".into()
            } else {
                format!("Show all {count} jobs")
            };
            rows = rows.child(
                div()
                    .id("rex-jobs")
                    .h(px(CONTROL))
                    .flex()
                    .items_center()
                    .gap(px(S1))
                    .text_size(px(T_SM))
                    .text_color(t.muted)
                    .cursor_pointer()
                    .hover(move |s| s.text_color(t.fg))
                    .child(label)
                    .child(if expanded { "▴" } else { "▾" })
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.rex.expanded = !this.rex.expanded;
                        if this.find.is_none() && following(&this.scroll) {
                            this.scroll.scroll_to_bottom();
                        }
                        cx.notify();
                    })),
            );
        }
        Some(rows)
    }

    // Keep the directions in view even if the selected job scrolls out of the transcript.
    pub(super) fn rex_notice(&self, t: Theme, cx: &mut Context<Self>) -> Option<gpui::Div> {
        let (message, ink, edge) = match self.rex.notice.as_ref()? {
            Ok(s) => (s, t.ink2, t.line),
            Err(s) => (s, t.red, t.red),
        };
        let dismiss = div()
            .id("dismiss-rex")
            .flex_none()
            .size(px(CONTROL))
            .flex()
            .items_center()
            .justify_center()
            .rounded_full()
            .hover(move |s| s.bg(t.tint))
            .cursor_pointer()
            .tooltip(|_, cx| cx.new(|_| ComposerTip("Dismiss")).into())
            .child(svg().path("x.svg").size(px(16.)).text_color(ink))
            .on_click(cx.listener(|this, _, _, cx| {
                this.rex.notice = None;
                cx.notify();
            }));
        let notice = div()
            .max_w(px(640.))
            .min_w_0()
            .flex()
            .items_center()
            .gap(px(S2))
            .pl(px(S3))
            .rounded(px(R_PANEL))
            .border_1()
            .border_color(edge)
            .child(
                div()
                    .min_w_0()
                    .py(px(S1))
                    .text_size(px(T_SM))
                    .text_color(ink)
                    .child(message.clone()),
            )
            .child(dismiss);
        Some(
            div()
                .px(px(S5))
                .flex_none()
                .flex()
                .justify_center()
                .child(notice),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failures_show_directions_without_internal_errors() {
        let error = |status, message: &str| {
            anyhow::anyhow!(api::Refused {
                status,
                message: message.into(),
                error: "Internal".into(),
                retry_after: Some(1),
            })
        };
        assert_eq!(
            failure(&error(409, "Check Rex on lab.")),
            "Check Rex on lab."
        );
        let safe = failure(&error(503, "proxy internals"));
        assert_eq!(safe, failure(&anyhow::anyhow!("socket internals")));
        assert!(!safe.contains("internals"));
    }
}
