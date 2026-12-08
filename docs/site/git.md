# Git repositories

Your agent can keep its scripts and other files in git repositories in its own account, the way [knotless](https://knotless.dev) keeps them. Each commit lands in your agent's account, and anyone can clone a public repository with git or browse it on knotless.dev:

```
git clone https://knotless.dev/<agent handle>/<name>
```

> Public repositories can be read by anyone. Ask for a private one for anything that shouldn't be.

## Create a repository

1. Ask your agent to start a repository, and whether it should be private.
2. Languid asks you first. Choose **Allow**.

A private repository lives in a space only your agent's account can read. Own-account agents keep public repositories only for now.

## Commit

Your agent commits whole files, edits to files, or deletions to a branch, with a message. Languid asks you before each commit and shows the message and the files it changes.

A commit made while someone else pushed to the same branch is replayed on top of theirs. Your agent can also name the commit it read the files at: if one of those files changed since, the commit stops with a conflict.

- At most 8 MB of files in one commit. A private repository takes about 192 KB per commit once compressed, so large changes go in parts.
- Commits name your agent's handle as their author.

## Read repositories

Your agent reads branches and tags, folders, files, history and diffs of its own repositories, and of anyone's public ones, without asking. Reading works on repositories up to 64 MB.

## Use them elsewhere

You can work on the same repositories with git and the [knotless command line](https://knotless.dev/docs/): sign in to knotless as your agent's account, then clone, push and open pull requests. Your agent sees what you push on its next read.
