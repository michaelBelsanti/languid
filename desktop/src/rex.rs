//! Owner actions for the open chat. No terminal data or commands pass through Desktop.
use super::*;

#[derive(Default)]
pub(super) struct Rex {
    pub(super) jobs: Vec<api::RexJob>,
    pub(super) expanded: bool,
    opening: Option<String>,
    // An unhandled session or error belongs to its job, never the composer.
    feedback: Option<(String, Result<String, String>)>,
}

impl Rex {
    pub(super) fn update(&mut self, jobs: Vec<api::RexJob>) {
        self.expanded &= jobs.len() > 1;
        self.feedback = self
            .feedback
            .take()
            .filter(|(id, _)| jobs.iter().any(|j| &j.job == id));
        self.jobs = jobs;
    }

    pub(super) fn detail(&self, job: &str) -> Option<&Result<String, String>> {
        self.feedback
            .as_ref()
            .filter(|(id, _)| id == job)
            .map(|(_, result)| result)
    }

    fn contains(&self, job: &api::RexJob) -> bool {
        self.jobs.iter().any(|j| {
            j.job == job.job && j.computer == job.computer && j.interactive == job.interactive
        })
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
        self.rex.feedback = None;
        cx.notify();
        let scope = (self.session_epoch, self.fresh_gen);
        #[cfg(all(target_os = "macos", not(feature = "mock-smoke")))]
        let window = cx.active_window();
        let requested = job.clone();
        let request = cx
            .background_executor()
            .spawn(async move { client.open_rex(&agent, &thread, &requested) });
        cx.spawn(async move |this, cx| {
            let result = request.await;
            // No local action on a history refresh, late response, hidden chat or mock service.
            #[cfg(all(target_os = "macos", not(feature = "mock-smoke")))]
            let selected = if let Ok(session) = &result {
                let (session, id) = (session.clone(), job.job.clone());
                let target = cx
                    .background_executor()
                    .spawn(async move { rex_mac::prepare(&session, &id) })
                    .await;
                let ready = target.filter(|target| {
                    this.read_with(cx, |v, cx| {
                        (v.session_epoch, v.fresh_gen) == scope
                            && v.view == View::Chat
                            && v.rex.contains(&job)
                            && window.is_some()
                            && window == cx.active_window()
                            && target.ready()
                    })
                    .unwrap_or(false)
                });
                if let Some(target) = ready {
                    cx.background_executor()
                        .spawn(async move { target.select() })
                        .await
                } else {
                    None
                }
            } else {
                None
            };
            let _ = this.update(cx, |this, cx| {
                if (this.session_epoch, this.fresh_gen) != scope {
                    return;
                }
                this.rex.opening = None;
                cx.notify();
                if this.view != View::Chat || !this.rex.contains(&job) {
                    return;
                }
                #[cfg(all(target_os = "macos", not(feature = "mock-smoke")))]
                if window == cx.active_window() && selected.is_some_and(|target| target.activate())
                {
                    return;
                }
                if this.find.is_none() && following(&this.scroll) {
                    this.scroll.scroll_to_bottom();
                }
                let detail = match result {
                    Ok(session) => Ok(session),
                    Err(e) if api::is_unauthorized(&e) => return this.fail(e, cx),
                    Err(e) => Err(failure(&e)),
                };
                this.rex.feedback = Some((job.job, detail));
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
            let button = outline("open-rex", action, t)
                .flex_none()
                .when(busy, |b| b.opacity(0.5).cursor_default())
                .when(!busy, |b| {
                    b.on_click(cx.listener(move |this, event: &gpui::ClickEvent, _, cx| {
                        if event.click_count() <= 1 {
                            this.open_rex(&job, cx);
                        }
                    }))
                });
            let mut row = div()
                .id(format!("rex-{}", j.job))
                .flex()
                .flex_col()
                .min_w_0()
                .py(px(S2))
                .border_t_1()
                .border_color(t.hair)
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(S3))
                        .child(title)
                        .child(button),
                );
            if let Some(detail) = self.rex.detail(&j.job) {
                let line = div().mt(px(S1)).min_w_0().text_size(px(T_SM));
                row = row.child(match detail {
                    Ok(session) => line
                        .flex()
                        .flex_wrap()
                        .items_center()
                        .gap(px(S1))
                        .text_color(t.muted)
                        .child("Select in Rex:")
                        .child(div().min_w_0().text_color(t.ink2).child(session.clone()))
                        .child(self.copier(cx).button(
                            format!("rex:{}:{session}", j.job),
                            session.clone(),
                            t,
                        )),
                    Err(message) => line.text_color(t.red).child(message.clone()),
                });
            }
            rows = rows.child(row);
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
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inline_detail_follows_only_the_matching_job() {
        let job = api::RexJob {
            job: "job_abcd".into(),
            label: "Test".into(),
            computer: "lab".into(),
            interactive: false,
            running: true,
        };
        let mut rex = Rex::default();
        rex.feedback = Some((job.job.clone(), Ok("languid-abcd".into())));
        rex.update(vec![job.clone()]);
        assert!(rex.detail("job_abcd").unwrap().is_ok());
        assert!(rex.detail("job_other").is_none());
        assert!(!rex.contains(&api::RexJob {
            computer: "other".into(),
            ..job.clone()
        }));
        rex.update(vec![]);
        rex.update(vec![job]);
        assert!(rex.detail("job_abcd").is_none());
    }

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
