#!/usr/bin/env python3
"""Loopback-only desktop fixture. All data lives in this process. No model or tools run.

    python3 dev/mock_languid.py 8787 --reply-seconds 15 --send-delay 2 --items-delay 1
    LANGUID_URL=http://127.0.0.1:8787 LANGUID_API_KEY=mock-token cargo run

Send in Scout's “Plan for next week” to pause for approval. Open “Editing the field
recordings” to scroll. Use --fail-first-send to retry a message after a lost receipt.
"""

import argparse
import base64
import io
import json
import wave
import math
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from itertools import count
from urllib.parse import parse_qs, urlparse
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

TOKEN = "mock-token"
OWNER = "did:plc:mock"
LABELS = {"scout": "Scout", "void": "void"}
HANDLES = {name: f"{name}.example" for name in LABELS}
CATALOG = [
    {"provider": "languid", "id": "glm-5.4", "name": "GLM 5.4", "levels": ["low", "high", "max"]},
    {"provider": "languid", "id": "inkling-2-small", "name": "Inkling 2 Small"},
    {"provider": "openrouter", "id": "anthropic/claude-sonnet", "name": "Claude Sonnet", "levels": ["low", "medium", "high"]},
    {"provider": "openai", "id": "gpt-5", "name": "GPT-5", "levels": ["minimal", "low", "medium", "high"]},
]
BLOCKS = [
    {"label": "owner", "description": "How you like to work.", "value": "Keep answers short and direct.", "limit": 5000, "readOnly": False, "pinned": True},
    {"label": "notes", "description": "Things to remember between threads.", "value": "Snail names: Marshell, Escargot Robbie.", "limit": 20000, "readOnly": False, "pinned": False},
    {"label": "languid-system", "description": "How Languid works.", "value": "You are an agent on Languid.", "limit": 8000, "readOnly": True, "pinned": True},
]
REPLIES = {
    "scout": "Here's a short plan.\n\n- **Monday:** Finish the desktop chat view.\n- **Tuesday:** Try the app on the Mac.\n\nKeep the rest of the week open for fixes.",
    "void": "Two people asked about the field recordings.\n\nI drafted a reply for you:\n\n> I recorded the dawn chorus from the footbridge. The first bird you hear is a wren.",
}
SLOW = {"label": "Waiting for compute", "tag": "Slow", "speed": "slow"}
REX_JOBS = [
    {"job": "job_debug", "label": "Debug the parser", "computer": "cumulus", "interactive": True, "running": True},
    {"job": "job_tests", "label": "Run tests", "computer": "lab", "interactive": False, "running": False},
]


def iso(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def you(text, images=0):
    return {"kind": "you", "text": text, **({"images": images} if images else {})}


def reply(text, *calls):
    return {"kind": "reply", "text": text, "steps": len(calls), "calls": list(calls)}


def thread(key, name, at, *items):
    return {"rkey": key, "name": name, "createdAt": at, "updatedAt": at,
            "items": [{**item, "at": at} for item in items]}


def sample_threads():
    log = [you("Can you help me edit the field recordings?"), reply("Let's take them one reel at a time. I'll keep a cut list.")]
    for n, place in enumerate(("Creek", "Marsh", "Footbridge", "Orchard", "High meadow", "Lake", "Pier", "Cove"), 1):
        log.extend([
            you(f"What would you keep from reel {n}, {place}?"),
            reply(f"**{place}** starts quietly. Keep the first {n + 10} seconds of `take-{n:02}.wav` for room tone.\n\nThe wind picks up at 01:{n * 4:02}. Fade out just before that."),
            you("Where should the next cut go?"),
            reply(f"Start the crossfade at **01:{n * 4 - 2:02}**. Give the two tracks a second of overlap.\n\n> {place}, reel {n} · 48 kHz stereo"),
        ])
    log.extend([
        you("Which takes open the piece?"),
        reply("## Opening sequence\n\n| Reel | Location | Fade out |\n| ---: | --- | ---: |\n| 1 | Creek | 01:04 |\n| 2 | Marsh | 01:08 |\n| 3 | Footbridge | 01:12 |\n\nKeep the *quietest* take first. See [the cue sheet](https://audio.example/cues)."),
        you("Show me how to name the exports."),
        reply("Use a two-digit prefix so the files stay in order.\n\n```python\nfrom pathlib import Path\n\nfor reel, name in enumerate(['Creek', 'Marsh', 'Footbridge'], 1):\n    output = Path('exports') / f'{reel:02}-{name.lower()}-dawn-chorus-stereo-48khz-master.wav'\n    print(output)\n```\n\n1. Listen to `01-creek` on headphones.\n2. Check the fades on speakers.\n3. Save a **lossless** master."),
    ])
    scout = [
        thread("3mkeep", "Memory keeper", "2026-12-09T21:00:00Z",
               {"kind": "routine", "name": "Memory keeper", "goal": "After a conversation settles, save what's worth keeping to memory."},
               reply("I added the snail names to `notes`.", {"what": "Save the names", "call": "notes", "where": "Memory", "status": "done"})),
        thread("3mbuild", "Why the build fails on CI", "2026-12-09T20:10:00Z",
               you("The build passes locally but fails on CI. Can you look?"),
               reply("CI resolves **two copies** of the parser. Your machine has one.\n\nPin the version in the workspace root:\n\n```sh\npnpm add -w @atproto/lex@0.4.0\npnpm install\n```\n\nThe second copy came from an old preview build.",
                     {"what": "Read the CI log", "call": "gh run view 9921 --log-failed", "where": "bash on cumulus", "status": "done", "output": "error: two copies of @atproto/lex (0.3.1, 0.4.0)"},
                     {"what": "Check which packages pull the old parser", "call": "pnpm why @atproto/lex", "where": "bash on cumulus", "status": "failed", "output": "ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND"},
                     {"what": "Read the API dependencies", "call": "packages/api/package.json", "where": "read on cumulus", "status": "done", "output": '{ "dependencies": { "@atproto/lex": "^0.3.1" } }'}),
               you("Pinned it. Green now, thanks."), reply("Good. I'll check the next few builds.")),
        thread("3mlong", "Editing the field recordings", "2026-12-09T19:00:00Z", *log),
        thread("3mnames", "Names for a snail", "2026-12-08T15:00:00Z", you("Give me three names for a snail."), reply("Marshell, Escargot Robbie, and Sir Slimesalot.")),
        thread("3mweek", "Plan for next week", "2026-12-05T09:00:00Z"),
        thread("3mslow", "Transcribe the interview", "2026-12-04T09:00:00Z", you("Transcribe the interview.")),
    ]
    scout.extend(thread(f"3mold{i:02}", f"Older thread {i}", f"2026-11-{i:02}T09:00:00Z") for i in range(1, 29))
    void = [thread("3mvoid", "Replies on Bluesky", "2026-12-09T12:00:00Z", you("Anything I should answer today?"), reply("Two replies are waiting for you."))]
    return {"scout": scout, "void": void}


def approval(agent, key, ident, now, tool, intention, **args):
    base = f"at://did:plc:{agent}/ai.languid."
    computer = {"computer": "cumulus"} if tool == "bash" else {}
    return {"uri": f"{base}approval.request/{ident}", "cid": f"mock-{ident}", "thread": key,
            "call": {"uri": f"{base}tool.call/{ident}", "cid": f"mock-call-{ident}"},
            "createdAt": iso(now), "expiresAt": iso(now + 86400), "tool": tool, **computer,
            "arguments": json.dumps({"call_intention": intention, **args}), "intention": intention,
            "question": f"{LABELS[agent]} would like to {intention[0].lower() + intention[1:]}",
            "sub": f"{tool} on cumulus" if computer else tool,
            "details": "\n".join(f"{k}: {v}" for k, v in args.items())}


class Failure(Exception):
    def __init__(self, message, code=400, error="InvalidRequest"):
        super().__init__(message)
        self.code = code
        self.body = {"error": error, "message": message}


class Service:
    def __init__(self, clock=time.time, reply_seconds=8):
        self.clock = clock
        self.reply_seconds = reply_seconds
        self.ids = count(1)
        self.polls = {}
        self.threads = sample_threads()
        self.runs = {}
        self.seen = {}
        self.modes = {"scout": "auto", "void": "ask"}
        self.models = {"scout": {**CATALOG[0], "reasoning": "high"}, "void": {**CATALOG[2], "reasoning": "medium"}}
        self.machines = [
            {"rkey": "3mkeepr", "when": "After a conversation goes quiet for 30 minutes", "value": {"name": "Memory keeper", "goal": "Save what's worth keeping to memory.", "enabled": True, "trigger": {"type": "threadSettled", "quietMinutes": 30}},
             "lastRun": {"thread": "3mkeep", "createdAt": "2026-12-09T21:00:00Z", "status": "done"}},
            {"rkey": "3mdigest", "when": "Every day", "value": {"name": "Morning digest", "goal": "Sum up what happened overnight on Bluesky and in Colibri.", "enabled": False, "trigger": {"type": "schedule", "startsAt": "2026-12-01T15:00:00Z", "intervalSeconds": 86400}}},
        ]
        # Standalone Inbox cards have no live run. The calendar request below does.
        self.approvals = {
            "scout": [{**approval("scout", "3mnames", "3maaa", clock(), "bash", "List the old drafts", command="ls drafts/"),
                       "always": {"command": "ls drafts/"}, "alwaysLabel": "Always allow ls drafts/ on cumulus"}],
            "void": [approval("void", "3mvoid", "3mbbb", clock(), "app.bsky.feed.post", "Reply about the field recordings", text="I recorded the dawn chorus from the footbridge.")],
        }

    def find_thread(self, agent, key):
        for t in self.threads[agent]:
            if t["rkey"] == key:
                return t
        raise Failure(f"unknown thread {key}")

    def active(self, t):
        r = self.runs.get(t.get("last"))
        return r if r and r["status"] == "running" else None

    def start(self, agent, body, now):
        prompt, images = body.get("prompt"), body.get("images", [])
        if not isinstance(images, list) or len(images) > 4:
            raise Failure("expected up to four images")
        for image in images:
            if not isinstance(image, dict) or not isinstance(image.get("data"), str):
                raise Failure("each image needs data and a mimeType")
            if image.get("mimeType") not in ("image/png", "image/jpeg", "image/gif", "image/webp"):
                raise Failure("expected a PNG, JPEG, GIF or WebP image")
        if not isinstance(prompt, str) or not (prompt.strip() or images):
            raise Failure("prompt is required")
        prompt = prompt.strip()
        client_id = body.get("clientMessageId")
        if "clientMessageId" in body and (not isinstance(client_id, str) or not 1 <= len(client_id) <= 128):
            raise Failure("clientMessageId must be a string of 1 to 128 characters")
        t = self.find_thread(agent, body["thread"]) if "thread" in body else None
        # As in startRunNow, retries refer to the original thread, even for a new-thread send.
        seen = self.seen.get((agent, client_id))
        if seen:
            old, text, uri = seen
            if text != prompt or (t is not None and t is not old):
                raise Failure("clientMessageId already used for another message", 409, "ClientMessageConflict")
            active = self.active(old)
            return {"thread": old["rkey"], "message": uri, "accepted": "duplicate",
                    "run": active["id"] if active else "", "since": len(active["events"]) if active else 0}
        if t is None:
            t = thread(f"3mnew{next(self.ids)}", " ".join(prompt.split())[:60] or "Pasted image", iso(now))
            self.threads[agent].append(t)
        uri = f"at://did:plc:{agent}/ai.languid.conversation.message/msg{next(self.ids)}"
        if client_id:
            self.seen[agent, client_id] = (t, prompt, uri)
        t["updatedAt"] = iso(now)
        t["items"].append({**you(prompt, len(images)), "at": iso(now), **({"clientMessageId": client_id} if client_id else {})})
        out = {"thread": t["rkey"], "message": uri}
        active = self.active(t)
        if active:
            return {**out, "accepted": "queued", "run": active["id"], "since": len(active["events"])}
        rid = t["last"] = f"run{next(self.ids)}"
        self.runs[rid] = {"id": rid, "agent": agent, "thread": t["rkey"], "status": "running", "events": [],
                          "startedAt": iso(now), "start": now, "stream": now + 1, "text": REPLIES[agent]}
        return {**out, "accepted": "started", "run": rid, "since": 0}

    @staticmethod
    def event(r, kind, **fields):
        r["events"].append({"seq": len(r["events"]), "type": kind, **fields})

    def decide(self, r, approved, now):
        card = r.pop("ask")
        self.approvals[r["agent"]].remove(card)
        self.event(r, "decision", id=r["id"], approved=approved)
        output = "Tuesday is free." if approved else "You denied this action."
        self.event(r, "tool_result", id=r["id"], tool="bash", output=output, isError=not approved)
        r["step"].update(status="done" if approved else "failed", output=output)
        if not approved:
            r["text"] = "I left your calendar alone. I can draft a plan from your notes."
        r["stream"] = now

    def finish(self, r, now, stopped=False):
        if r.get("ask"):
            self.decide(r, False, now)
        r.update(status="done", finishedAt=iso(now))
        partial = r.pop("partial", "")
        text = partial if stopped else r["text"]
        item = reply(text, r["step"]) if "step" in r else reply(text)
        if stopped:
            r["stopped"] = True
            item.update(error="Stopped", errorTone="quiet")
        else:
            self.event(r, "text", text=text)
        t = self.find_thread(r["agent"], r["thread"])
        t["updatedAt"] = iso(now)
        t["items"].append({**item, "at": iso(now)})

    def advance(self, r, now):
        # Work advances by elapsed time, even if nobody polled getRun while away.
        if r["status"] != "running" or r.get("ask") or now < r["start"] + 0.6:
            return
        if not r["events"]:
            if r["thread"] == "3mweek":
                card = approval(r["agent"], r["thread"], r["id"], r["start"] + 0.6, "bash", "Check the calendar for next week", command="gcal list --week next")
                card["run"] = r["id"]
                self.approvals[r["agent"]].insert(0, card)
                r["ask"] = card
                r["step"] = {"what": card["intention"], "where": card["sub"], "call": "gcal list --week next", "status": "running"}
                call = {"id": r["id"], "tool": "bash", "computer": "cumulus", "arguments": card["arguments"]}
                # No step field here: simulate an older host for the reattachment smoke.
                self.event(r, "tool_call", **call)
                self.event(r, "approval", **call, request=card["uri"])
                return
            step = {"what": "Read the project notes", "where": "read", "call": "notes.md", "status": "running"}
            self.event(r, "tool_call", id=r["id"], tool="read", step=step,
                       arguments=json.dumps({"path": "notes.md", "call_intention": step["what"]}))
            self.event(r, "tool_result", id=r["id"], tool="read", output="Project notes", isError=False)
            r["step"] = {**step, "status": "done", "output": "Project notes"}
        end = r["stream"] + self.reply_seconds
        if now >= end:
            self.finish(r, end)
        elif now > r["stream"]:
            words = r["text"].split(" ")
            shown = int(len(words) * (now - r["stream"]) / self.reply_seconds)
            if shown:
                r["partial"] = " ".join(words[:shown])

    def state(self, agent):
        runs = [r for r in self.runs.values() if r["agent"] == agent]
        live = [r for r in runs if r["status"] == "running"]
        if live:
            r = next((r for r in live if r.get("ask")), live[0])
            return {"state": "waiting" if r.get("ask") else "running", "thread": r["thread"]}
        return {"state": "done" if runs and runs[-1]["finishedAt"] > iso(self.clock() - 3600) else "idle"}

    def listing(self, t):
        live = self.active(t)
        row = {k: t[k] for k in ("rkey", "name", "createdAt", "updatedAt")}
        row.update(title=t["name"], named=True, messages=len(t["items"]),
                   preview=next((i["text"][:100] for i in t["items"] if i["kind"] == "you"), ""))
        if live:
            row["state"] = "waiting" if live.get("ask") else "running"
        elif t["rkey"] == "3mold27" and not t.get("last"):
            row["state"] = "failed"
        return row

    def call(self, method, data):
        now = self.clock()
        for r in self.runs.values():
            self.advance(r, now)
        if method == "session.get":
            return {"did": OWNER, "handle": "cameron.example", "via": "session", "agents": list(LABELS), "agentHandles": HANDLES, "agentLabels": LABELS}
        if method in ("agent.getRun", "agent.stopRun"):
            rid = data.get("run")
            r = self.runs.get(rid) if isinstance(rid, str) else None
            if not r:
                raise Failure("no such run", 404, "RunNotFound")
            if method == "agent.stopRun":
                stopped = r["status"] == "running"
                if stopped:
                    self.finish(r, now, stopped=True)
                return {"stopped": stopped}
            try:
                since = max(0, int(data.get("since", 0)))
            except ValueError:
                since = 0
            fields = ("id", "agent", "thread", "status", "partial", "startedAt", "finishedAt", "stopped")
            return {**{k: r[k] for k in fields if k in r}, "run": r["id"], "owner": OWNER,
                    "events": r["events"][since:], "next": len(r["events"])}
        # Bluesky is the owner's own account: no agent.
        if method == "bluesky.getFeed":
            self.bluesky_reads = getattr(self, "bluesky_reads", 0) + 1
            author = {"did": "did:plc:bob", "handle": "bob.test", "name": "Bob"}
            root = {"uri": "at://did:plc:bob/app.bsky.feed.post/1", "cid": "bafy1"}
            if data.get("view") == "notifications":
                return {"notices": [
                    {"uri": "at://did:plc:bob/app.bsky.feed.like/k", "reason": "like", "author": author, "words": "liked your post", "time": "2m", "read": False, "subject": "My post"},
                    {"uri": "at://did:plc:bob/app.bsky.feed.post/r", "reason": "reply", "author": author, "words": "replied", "time": "10m", "read": True,
                     "post": {"uri": "at://did:plc:bob/app.bsky.feed.post/r", "cid": "bafyr", "root": root, "text": "Agreed."}},
                ]}
            posts = [{"uri": root["uri"], "cid": "bafy1", "root": root, "author": author, "text": "Hello from Bluesky", "time": "4m",
                      "url": "https://bsky.app/profile/bob.test/post/1", "replies": 2, "reposts": 1, "likes": 1234,
                      **({"liked": "at://did:plc:scout/app.bsky.feed.like/l"} if getattr(self, "bluesky_liked", False) else {}),
                      "context": "Reposted by Carol", "replyTo": "Reply to dan.test",
                      "external": {"url": "https://example.com", "title": "A story", "host": "example.com"},
                      "quote": {"name": "Dan", "handle": "dan.test", "text": "Quoted words"}}]
            return {"posts": posts, **({} if data.get("cursor") else {"cursor": "c2"})}
        if method == "bluesky.act":
            if data.get("action") == "like":
                self.bluesky_liked = True
                return {}
            if data.get("action") == "post":
                return {"message": "Replied." if data.get("parent") else "Posted."}
            return {}
        agent = data.get("agent")
        if not isinstance(agent, str) or agent not in self.threads:
            raise Failure("no such agent", 404, "AgentNotFound")
        if method == "voice.transcribe":
            if data.get("mimeType") != "audio/wav":
                raise Failure("expected WAV")
            try:
                audio = base64.b64decode(data.get("audio", ""), validate=True)
                with wave.open(io.BytesIO(audio)) as wav:
                    if wav.getnchannels() != 1 or wav.getsampwidth() != 2 or not wav.getnframes():
                        raise Failure("expected mono PCM")
                    if math.ceil(wav.getnframes() / wav.getframerate()) != data.get("seconds"):
                        raise Failure("wrong duration")
            except (wave.Error, EOFError, ValueError, TypeError):
                raise Failure("invalid audio")
            return {"text": "a spoken draft"}
        if method == "agent.run":
            return self.start(agent, data, now)
        if method == "thread.list":
            q = data.get("q", "").strip().casefold()
            rows = []
            for t in self.threads[agent]:
                row = self.listing(t)
                if q:
                    row["excerpt"] = next((i["text"][:120] for i in t["items"] if q in i.get("text", "").casefold()), "")
                    if q not in t["name"].casefold() and not row["excerpt"]:
                        continue
                rows.append(row)
            return {"threads": sorted(rows, key=lambda t: t["updatedAt"], reverse=True)}
        if method == "thread.openRex":
            if data == {"agent": "scout", "thread": "3mbuild", "job": "job_debug"}:
                return {"session": "languid-123456789abc", "computer": "cumulus", "message": "In Rex on cumulus, select languid-123456789abc."}
            if data == {"agent": "scout", "thread": "3mbuild", "job": "job_tests"}:
                raise Failure("Reconnect lab to open this log.", 409, "ComputerOffline")
            raise Failure("No such job in this thread.", 404, "JobNotFound")
        if method in ("thread.getItems", "thread.activity", "agent.getContext"):
            try:
                t = self.find_thread(agent, data.get("thread"))
            except Failure:
                if method == "thread.activity":
                    raise Failure("no such thread", 404, "ThreadNotFound")
                raise
            live = self.active(t)
            waiting = {"waiting": SLOW} if t["rkey"] == "3mslow" and not t.get("last") else {}
            if method == "thread.activity":
                return {"pending": 0, "run": live["id"] if live else "", "last": t.get("last", ""), **waiting}
            if method == "agent.getContext":
                return {"messages": [
                    {"role": "assistant", "content": [{"type": "text", "text": i["text"]}]} if i["kind"] == "reply"
                    else {"role": "user", "content": i.get("text", i.get("goal"))} for i in t["items"]
                ]}
            items = t["items"][:]
            if live and "step" in live:
                items.append({**reply("", live["step"]), "at": live["startedAt"]})
            rex = {"rexJobs": REX_JOBS} if agent == "scout" and t["rkey"] == "3mbuild" else {}
            return {"items": items[-200:], "hidden": max(0, len(items) - 200), **({"run": live["id"]} if live else {}), **waiting, **rex}
        if method == "home.get":
            try:
                zone = ZoneInfo(data.get("zone", "UTC"))
            except (ValueError, ZoneInfoNotFoundError):
                zone = timezone.utc
            hour = datetime.fromtimestamp(now, zone).hour
            part = "Morning" if 4 <= hour < 12 else "Afternoon" if 12 <= hour < 18 else "Evening"
            chats = (t for t in self.threads[agent] if not t["items"] or t["items"][0]["kind"] != "routine")
            recent = max(chats, key=lambda t: t["updatedAt"])
            return {"greeting": f"{part}, Cameron", "agents": [{"name": a, **self.state(a)} for a in LABELS],
                    "ideas": [{"text": f"Pick up “{recent['name']}”", "sub": "Recent thread", "thread": recent["rkey"]},
                              {"text": "Every morning, sum up what happened overnight", "sub": "A routine"},
                              {"text": "Here’s a project I’m working on…", "sub": f"Tell {LABELS[agent]} what you’re up to"}]}
        if method == "approval.list":
            return {"approvals": [a for a in self.approvals[agent] if "thread" not in data or a["thread"] == data["thread"]]}
        if method == "approval.answer":
            if not isinstance(data.get("approved"), bool):
                raise Failure("approved must be true or false")
            card = next((a for a in self.approvals[agent] if a["uri"] == data.get("request")), None)
            if not card:
                raise Failure("no longer waiting", 409, "NotWaiting")
            if "run" in card:
                self.decide(self.runs[card["run"]], data["approved"], now)
            else:
                self.approvals[agent].remove(card)
            if data["approved"] and data.get("always") and card.get("always"):
                return {"rule": {"tool": card["tool"], "computer": card["computer"], **card["always"]}}
            return {}
        if method == "agent.setApproval":
            if data.get("approval") not in ("ask", "auto", "allow"):
                raise Failure("unknown approval mode")
            self.modes[agent] = data["approval"]
            return {"approval": self.modes[agent]}
        if method == "model.picker":
            return {"current": self.models[agent], "groups": [{"label": "Languid", "models": CATALOG[:2]}, {"label": "All models", "models": CATALOG[2:]}]}
        if method == "agent.setModel":
            cur = self.models[agent]
            if "model" in data or "provider" in data:
                cur = next((m for m in CATALOG if m["id"] == data.get("model") and m["provider"] == data.get("provider")), None)
                if not cur:
                    raise Failure("unknown model")
            reasoning = data.get("reasoning", self.models[agent]["reasoning"])
            if cur.get("levels") and reasoning not in cur["levels"]:
                reasoning = cur["levels"][0]
            self.models[agent] = {**cur, "reasoning": reasoning}
        model = {k: self.models[agent][k] for k in ("provider", "id", "reasoning")}
        if method == "agent.setModel":
            return {"model": {**model, "speed": "fast"}}
        if method == "agent.describe":
            return {"name": agent, "did": f"did:plc:{agent}", "handle": HANDLES[agent], "model": model,
                    "blocks": BLOCKS if agent == "scout" else [], "approval": self.modes[agent]}
        machines = self.machines if agent == "scout" else []
        if method == "routines.list":
            return {"machines": machines}
        if method == "routines.update":
            for machine in machines:
                if machine["rkey"] == data.get("rkey") and "enabled" in data:
                    machine["value"]["enabled"] = data["enabled"]
                    return {}
        raise Failure(method, 404, "MethodNotImplemented")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def dispatch(self, path, data):
        service = self.server.service
        if path == "/oauth/login/start":
            login = str(next(service.ids))
            service.polls[login] = 0
            return {"login": login, "secret": "s", "code": "KQ7-M2P", "url": f"http://127.0.0.1:{self.server.server_port}/oauth/login?flow={login}", "expiresIn": 600}
        if path == "/oauth/login/poll":
            login = data.get("login")
            if not isinstance(login, str) or login not in service.polls:
                raise Failure("no such login", 404, "LoginNotFound")
            service.polls[login] += 1
            if service.polls[login] < 2:
                return {"status": "pending"}
            return {"status": "done", "did": OWNER, "handle": "cameron.example", "token": TOKEN, "expiresAt": iso(service.clock() + 86400)}
        if path == "/oauth/login":
            return {"message": "Mock sign-in. You can close this tab."}
        if self.headers.get("authorization") != f"Bearer {TOKEN}":
            raise Failure("sign in", 401, "AuthRequired")
        method = path.removeprefix("/xrpc/ai.languid.")
        write = method in ("agent.run", "thread.openRex", "voice.transcribe", "agent.stopRun", "agent.setModel", "agent.setApproval", "approval.answer", "routines.update", "bluesky.act")
        if write != (self.command == "POST"):
            raise Failure("wrong HTTP method", 405, "MethodNotAllowed")
        result = service.call(method, data)
        if method == "agent.run" and self.server.fail_first_send:
            self.server.fail_first_send = False
            raise Failure("Mock: receipt lost after accepting your message", 503, "Unavailable")
        return result

    def handle_request(self):
        url = urlparse(self.path)
        try:
            if self.command == "POST":
                data = json.loads(self.rfile.read(int(self.headers.get("content-length", 0))) or b"{}")
            else:
                data = {k: v[0] for k, v in parse_qs(url.query).items()}
            if not isinstance(data, dict):
                raise Failure("expected a JSON object")
            # Freeze the snapshot, then release the lock before delaying or writing to the socket.
            with self.server.lock:
                body = json.dumps(self.dispatch(url.path, data)).encode()
            code = 200
        except Failure as e:
            code, body = e.code, json.dumps(e.body).encode()
        except ValueError:
            code, body = 400, b'{"error":"InvalidRequest","message":"invalid JSON"}'
        delay = self.server.delays.get(url.path, 0)
        if delay:
            time.sleep(delay)
        try:
            self.send_response(code)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass  # The app switched threads while this response was delayed.

    do_GET = do_POST = handle_request

    def do_HEAD(self):
        self.send_response(200)
        self.end_headers()


class Server(ThreadingHTTPServer):
    def __init__(self, port, service, send_delay=0, items_delay=0, fail_first_send=False):
        super().__init__(("127.0.0.1", port), Handler)
        self.lock = threading.Lock()
        self.service = service
        self.fail_first_send = fail_first_send
        self.delays = {"/xrpc/ai.languid.agent.run": send_delay, "/xrpc/ai.languid.thread.getItems": items_delay}


def seconds(value):
    value = float(value)
    if value < 0 or not math.isfinite(value):
        raise argparse.ArgumentTypeError("expected a nonnegative number of seconds")
    return value


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("port", type=int, nargs="?", default=8787)
    parser.add_argument("--reply-seconds", type=seconds, default=8, help="time to stream each reply after the first second")
    parser.add_argument("--send-delay", type=seconds, default=0, help="delay the receipt after accepting each message")
    parser.add_argument("--items-delay", type=seconds, default=0, help="delay each thread snapshot after reading it")
    parser.add_argument("--fail-first-send", action="store_true", help="return HTTP 503 after accepting the first message")
    args = parser.parse_args()
    with Server(args.port, Service(reply_seconds=args.reply_seconds), args.send_delay, args.items_delay, args.fail_first_send) as server:
        print(f"mock Languid on http://127.0.0.1:{server.server_port}", flush=True)
        server.serve_forever()
