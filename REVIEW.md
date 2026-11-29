# Review

## Tests

A test here proves a behaviour a player, a reader of the files, or the pipeline would notice breaking. Before you keep one, break the code it claims to cover. If the test still passes, rewrite it or delete it.

Four shapes fail review:

- **Asserts nothing.** The body calls the code and stops, or the only check is that it did not raise. Assert the result: the status, the value, the file written.
- **Pins wording.** A full rendered sentence compared with `assert.match` or `assertEqual`. Assert what the sentence says (the sign, the number, which of two verdicts, that a reason is shown). Exact wording belongs in the unit test of the one function that writes it, and only when the wording is the contract.
- **Reads source text.** `readFileSync` or `grep` on a `.js`/`.py` file, then asserts on tokens in it. Call the code and compare what it returns with the module that owns the rule.
- **Name promises more than the body checks.** "Hides the pills" that counts redraws, "refuses X" that only checks the exit code. The name is the claim, so assert the claim. If the body cannot reach it, fix the harness, not the name.

An error shown "in words" is behaviour: assert that a readable message appears, is shown, and differs from other errors. Do not assert its sentence.

Exact words are the contract in three places only. The unit test of the one function that writes a line players or subscribers read (results text, change lines, share previews, feed entries). A promise the product makes verbatim, such as what a token can do. A pipeline refusal or CLI line, where the message is all the operator gets: it names the id, the period or the count and the command to run, so the test asserts it. Every other test asserts the fact, not the sentence.

A test whose behaviour another test already covers is deleted, not rewritten. Say which test covers it in the PR.

@review-forge.md
