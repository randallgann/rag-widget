/**
 * Wave 0 stub — demoWidgetService.test.ts
 * Owner: 17-03 / Wave 2
 *
 * These are placeholder tests (it.todo) that will be filled in by plan 17-03.
 * They exist here so the test suite has a feedback loop from the first commit.
 */

describe('demoWidgetService', () => {
  describe('createDemoWidget', () => {
    it.todo('creates a Widget row with isDemo=true and expiresAt set to 24h from now');

    it.todo('sets userId to DEMO_ACCOUNT_ID (00000000-0000-0000-0000-000000000001)');

    it.todo('does NOT call transcriptionTriggerService (cost ceiling invariant)');

    it.todo('embeds only the first caption chunk, not the full transcript');
  });

  describe('adoptDemoContent', () => {
    it.todo('re-keys Widget.userId to newUserId and clears isDemo + expiresAt');

    it.todo('re-keys ContentSource.userId to newUserId');

    it.todo('does NOT rename the Qdrant collection (qdrantCollectionName column used as-is)');
  });

  describe('cleanupExpiredWidget', () => {
    it.todo('destroys ContentSource rows before destroying the Widget row');

    it.todo('is a no-op if the widget does not exist');

    it.todo('is a no-op if the widget has isDemo=false');

    it.todo('Pub/Sub enqueue fires for full background processing on adoption');
  });
});
