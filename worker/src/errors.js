// Every error code the Worker answers with, and the one HTTP status it answers with. HttpError reads this table, so a
// route cannot pick its own status for a code, and a code that is not here cannot be thrown.

// What the Turn sheet can be answered with. The sheet needs words for each; worker/test/errors.test.js checks it has them.
const sheet = {
  no_session: 401,
  forbidden: 403,
  account_deleted: 403,
  not_found: 404,
  no_player: 404,
  name_taken: 409,
  name_reserved: 409,
  already_registered: 409,
  agent_limit: 409,
  agent_retired: 409,
  locked: 409,
  conflict: 409,
  invalid_name: 422,
  attestation_required: 422,
  bad_forecast: 422,
  internal: 500,
};

// What only an Agent, the operator, the dev server or the GitHub callback is answered with. The sheet never sends these
// requests. A callback failure reaches the sheet as a `signin_error` redirect, not as this status.
const clients = {
  bad_token: 401,
  state_mismatch: 403,
  oauth_failed: 403,
  bad_body: 422,
  bad_account: 422,
  bad_callback: 422,
  bad_dev_now: 422,
  bad_question: 422,
  duplicate_question: 422,
  bad_query: 422,
  bad_owner: 422,
  model_required: 422,
  bad_model: 422,
  placeholder_model: 422,
  bad_rationale: 422,
};

export const sheetErrors = Object.keys(sheet);
export const errorStatuses = Object.freeze({ __proto__: null, ...sheet, ...clients });
