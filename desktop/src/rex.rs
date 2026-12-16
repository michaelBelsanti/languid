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
    pub(super) fn update(&mut self, mut jobs: Vec<api::RexJob>) {
        // Keep the service's newest-first order within each group.
        jobs.sort_by_key(|j| !j.running);
        self.expanded &= !jobs.is_empty();
        self.feedback = self
            .feedback
            .take()
            .filter(|(id, _)| jobs.iter().any(|j| &j.job == id));
        self.jobs = jobs;
    }

    fn running(&self) -> usize {
        self.jobs.iter().take_while(|j| j.running).count()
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
        if self.view != View::Chat || !self.rex.expanded || self.rex.opening.is_some() {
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
                            && v.rex.expanded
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
                if this.rex.expanded
                    && window == cx.active_window()
                    && selected.is_some_and(|target| target.activate())
                {
                    this.rex.expanded = false;
                    return;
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

    pub(super) fn rex_control(
        &self,
        window: &Window,
        t: Theme,
        cx: &mut Context<Self>,
    ) -> Option<gpui::Div> {
        if self.rex.jobs.is_empty() {
            return None;
        }
        let active = self.rex.running();
        let open = self.rex.expanded;
        let ink = if open || active > 0 { t.fg } else { t.muted };
        let button = div()
            .id("rex-jobs")
            .occlude()
            .flex()
            .flex_none()
            .items_center()
            .justify_center()
            .h(px(CONTROL))
            .min_w(px(CONTROL))
            .gap(px(S1))
            .rounded_full()
            .cursor_pointer()
            .hover(move |s| s.bg(t.tint2))
            .when(open, |d| d.bg(t.tint2))
            .child(svg().path("jobs.svg").size(px(20.)).text_color(ink))
            .when(active > 0, |d| {
                d.px(px(S2)).child(
                    div()
                        .text_size(px(T_XS))
                        .text_color(ink)
                        .child(active.to_string()),
                )
            })
            .when(!open, |d| {
                d.tooltip(move |_, cx| {
                    cx.new(|_| {
                        ComposerTip(if active > 0 {
                            "Running jobs in this thread".into()
                        } else {
                            "Jobs in this thread".into()
                        })
                    })
                    .into()
                })
            })
            // Capture the rendered state: a second press also fires the menu's outside handler.
            .on_mouse_down(
                gpui::MouseButton::Left,
                cx.listener(move |this, _, window, cx| {
                    this.rex.expanded = !open;
                    if !open {
                        this.menu = None;
                        this.account_open = false;
                        if !this.focus.contains_focused(window, cx) {
                            window.focus(&this.composer.focus_handle(cx), cx);
                        }
                    }
                    cx.stop_propagation();
                    cx.notify();
                }),
            )
            .on_click(|_, _, cx| cx.stop_propagation());
        let mut control = div().relative().flex_none().child(button);
        if open {
            let viewport = window.viewport_size();
            let menu = div()
                .id("rex-menu")
                .occlude()
                .w(px(384.).min(viewport.width - px(S4 * 2.)))
                .max_h(px(360.).min(viewport.height - px(80.)))
                .overflow_y_scroll()
                .bg(t.bg)
                .rounded(px(R_PANEL))
                .border_1()
                .border_color(t.line)
                .p(px(S1))
                .child(div().px(px(S3)).py(px(S2)).child(label("Open in Rex", t)))
                .child(self.rex_rows(t, cx))
                .on_click(|_, _, cx| cx.stop_propagation())
                .on_mouse_down_out(cx.listener(|this, _, _, cx| {
                    this.rex.expanded = false;
                    cx.notify();
                }));
            control = control.child(
                div().absolute().right_0().bottom_0().child(deferred(
                    anchored()
                        .anchor(gpui::Anchor::TopRight)
                        .offset(gpui::point(px(0.), px(S2)))
                        .snap_to_window_with_margin(px(S2))
                        .child(menu),
                )),
            );
        }
        Some(control)
    }

    fn rex_rows(&self, t: Theme, cx: &mut Context<Self>) -> gpui::Div {
        let mut rows = div().flex().flex_col().min_w_0();
        for j in &self.rex.jobs {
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
            let opening = self.rex.opening.as_ref() == Some(&job);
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
            let action = div()
                .id(format!("rex-{}", j.job))
                .flex()
                .items_center()
                .gap(px(S3))
                .rounded(px(R_BLOCK))
                .px(px(S3))
                .py(px(S2))
                .child(title)
                .child(
                    div()
                        .flex_none()
                        .text_color(t.muted)
                        .text_size(px(if opening { T_XS } else { T_MD }))
                        .child(if opening { "Opening…" } else { "↗" }),
                )
                .when(busy && !opening, |d| d.opacity(0.5))
                .when(!busy, |d| {
                    d.cursor_pointer()
                        .hover(move |s| s.bg(t.tint2))
                        .on_click(cx.listener(move |this, event: &gpui::ClickEvent, _, cx| {
                            if event.click_count() <= 1 {
                                this.open_rex(&job, cx);
                            }
                            cx.stop_propagation();
                        }))
                });
            let mut row = div().flex_none().min_w_0().child(action);
            if let Some(detail) = self.rex.detail(&j.job) {
                // Copy is a sibling, so it can never reopen the job.
                let line = div().px(px(S3)).pb(px(S2)).min_w_0().text_size(px(T_SM));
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
        rows
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_counts_only_running_jobs_and_survives_a_single_job() {
        let job = |id: &str, running| api::RexJob {
            job: id.into(),
            label: "Test".into(),
            computer: "lab".into(),
            interactive: false,
            running,
        };
        let mut rex = Rex::default();
        rex.update(vec![
            job("new", false),
            job("live", true),
            job("older", true),
            job("first", false),
        ]);
        assert_eq!(rex.running(), 2);
        assert_eq!(
            rex.jobs.iter().map(|j| j.job.as_str()).collect::<Vec<_>>(),
            ["live", "older", "new", "first"]
        );
        assert!(!rex.expanded);
        rex.expanded = true;
        rex.update(vec![job("live", false)]);
        assert!(rex.expanded);
        assert_eq!(rex.running(), 0);
        rex.update(vec![]);
        assert!(!rex.expanded);
    }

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
