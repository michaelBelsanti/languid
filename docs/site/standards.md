# Standards

Standards are what you expect from your agent: a moment from a conversation, and what a good reply looks like. Languid checks your agent against them before you change anything, so a new model or new instructions don't quietly undo what already works.

Open **Standards** from your agent’s menu (click its name at the top of the sidebar) to see them, check them, and see how each check went.

## Add a standard

Under any reply, click 👍 if it was good or 👎 if it was wrong, then say what was good about it or what your agent should have done. **Save as a standard** keeps that moment: the conversation up to it, your note, and your agent’s memory as it was.

Tick **Hold out** to keep a standard out of your agent’s sight. Your agent can write standards for themself too; the gate counts only yours and the held-out ones.

## Check them

**Check all** runs every standard a few times on a copy of your agent, so your agent’s real conversations and memory stay as they are. **Run the gate** checks your standards and the held-out ones, and passes only when every trial passes. Each standard’s page shows what it asks, how it’s graded, and every trial with its transcript.

Checks spend model credit, like a conversation would. A judge model grades the checks that need judgment; pick it under **Settings** on the Standards page, along with how many trials a day your agent may start on their own.

## For developers

Standards are evals in the code and the command line: `languid eval add`, `languid eval run` and the `ai.languid.eval.*` lexicons. [Evals](/docs/evals) covers the case format, graders, runs and the training corpus.
