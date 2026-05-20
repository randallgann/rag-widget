/**
 * Wave 0 stub — apiKeyAuth.demo.test.ts
 * Owner: 17-02 / Task 1 / Wave 2
 *
 * These are placeholder tests (it.todo) that will be filled in by plan 17-02.
 * They exist here so the test suite has a feedback loop from the first commit.
 */

describe('apiKeyAuth — is_demo bypass', () => {
  describe('when widget.isDemo is true and widget.status is active', () => {
    it.todo('grants access without an X-API-Key header (is_demo bypass)');

    it.todo('sets req.widget to the loaded widget row');

    it.todo('sets req.widgetUserId to widget.userId');

    it.todo('returns 410 and triggers lazy cleanup when widget.expiresAt is in the past');
  });

  describe('when widget.isDemo is false', () => {
    it.todo('falls through to the existing API key path unchanged');

    it.todo('returns 401 when no X-API-Key header is present');
  });

  describe('security invariants', () => {
    it.todo('isDemo is read from DB, never from req.body or req.query');

    it.todo('bypass does not activate for an inactive is_demo widget (status != active)');
  });
});
