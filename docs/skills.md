# Installed Agent Skills

Languid discovers user-installed [Agent Skills](https://agentskills.io) on connected computers. This uses the existing `SKILL.md` format, not a Languid package format.

Put a skill at `~/.agents/skills/<name>/SKILL.md` on the computer where its tools run:

```markdown
---
name: rex
description: Work with Rex terminal sessions on this computer.
---
Instructions for using Rex. Use verified absolute executable paths if the
runner service does not have the same PATH as your interactive terminal.
```

The runner checks this directory at startup and about once a minute while polling. It sends only the name, description and absolute file path to the service. Each agent sees those fields and the source computer for computers attached to it. Skill bodies are not added automatically: the agent explicitly reads the listed file on that computer when the task calls for it. Relative references belong to that skill's directory, on the same computer.

## Permissions and trust

Skills are untrusted guidance. Discovering or reading one does not grant tools, access to another computer, approval, or permission to execute scripts or install software. The existing computer-tool approval path still applies, including to reading the skill. An `allowed-tools` field does not grant access. Do not put secrets in skill names or descriptions: these are sent to the service and model as context.

The runner service can have a different PATH from an interactive terminal. Installing a skill does not install its CLI or change PATH. Check the executable on the source computer and use a verified absolute path if needed. This feature does not source shell profiles or modify service environments.

## MVP limits

- Only direct children of `~/.agents/skills` are discovered. Symlinked skill directories work. There is no project-directory scan, recursive catalog scan or configurable search path yet.
- `SKILL.md` needs YAML frontmatter with a name and description. YAML parsing uses pi's existing parser, including multiline descriptions. Names use lowercase letters, digits and single hyphens, up to 64 characters; descriptions are at most 1024 characters. Malformed or unreadable files are skipped.
- The runner reads at most the first 16 KiB of each file to find frontmatter, checks at most 100 directory entries, and caps metadata at 24,000 characters per computer. No scripts are executed during discovery.
- Skills with `disable-model-invocation: true` are omitted. There is no new slash-command invocation UI.
- Indexes are a live service cache, not skill copies or durable records. A service restart waits for runners to report again; an offline computer's last index can be stale. Older runners provide no index. Both updated runner and service are needed.
- The same skill name on different computers remains distinct by computer and path. No skill content is copied between computers.

Catalog discovery (including vit), network downloads, installation, updates, dependency resolution and trust/review workflows are outside this MVP. Install and review skills yourself first. This feature provides neither a distribution system nor automatic trust in installed guidance.
