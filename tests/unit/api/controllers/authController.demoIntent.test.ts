/**
 * Wave 0 stub — authController.demoIntent.test.ts
 * Owner: 17-05 / Task 1 / Wave 3
 *
 * These are placeholder tests (it.todo) that will be filled in by plan 17-05.
 * They exist here so the test suite has a feedback loop from the first commit.
 */

describe('authController — demoIntent session passthrough', () => {
  describe('initiateLogin', () => {
    it.todo('stores demoIntent in session when demoWidgetId query param is present');

    it.todo('stores optional demoYoutubeUrl in demoIntent when provided');

    it.todo('clears stale demoIntent when demoWidgetId query param is absent');

    it.todo('does NOT clear checkoutIntent when demoWidgetId is absent (independent intents)');
  });

  describe('handleCallback', () => {
    it.todo('reads and deletes demoIntent from session (one-time consume / no replay)');

    it.todo('calls adoptDemoContent with the resolved userId and demoWidgetId');

    it.todo('enqueues full Pub/Sub processing when demoIntent.youtubeUrl is present');

    it.todo('redirects to dashboard with demo_widget_id query param when demoIntent present');

    it.todo('falls back to standard dashboard redirect when demoIntent is absent');
  });
});
