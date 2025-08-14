# End-to-End (E2E) Testing Strategy Design Document

## Executive Summary

This document outlines the implementation strategy for introducing End-to-End (E2E) testing to the RAG Widget application. E2E testing will validate critical user journeys through automated browser interactions, ensuring the entire application stack works correctly from the user's perspective.

## 1. Introduction

### 1.1 Current State
- The application currently has no automated testing infrastructure
- Quality assurance relies on manual testing
- Integration issues between microservices are discovered late in development

### 1.2 Objectives
- Implement automated browser-based testing for critical user workflows
- Validate integration between all 6 microservices
- Ensure real-time features (WebSockets, Pub/Sub) work correctly
- Reduce regression bugs and improve deployment confidence

### 1.3 What is E2E Testing?

**End-to-End (E2E) Testing** is a testing methodology where:
- Tests simulate real user behavior through actual browser interactions
- The entire application stack is tested (frontend, backend, databases, third-party services)
- User journeys are validated from start to finish
- Tests run in real browsers using automation frameworks
- Both happy paths and edge cases are covered through UI interactions

This differs from:
- **Unit Testing**: Tests individual functions/components in isolation
- **Integration Testing**: Tests how different modules work together
- **E2E Testing**: Tests complete user workflows through the actual UI

## 2. Framework Analysis

### 2.1 Framework Comparison

| Framework | Playwright | Cypress | Selenium | Puppeteer |
|-----------|------------|---------|----------|-----------|
| **Browser Support** | Chrome, Firefox, Safari, Edge | Chrome-based primarily | All major browsers | Chrome/Chromium only |
| **Language Support** | JS, Python, C#, Java | JavaScript only | Multiple languages | JavaScript |
| **WebSocket Support** | Native | Via plugins | Manual implementation | Limited |
| **Learning Curve** | Moderate | Easy | Steep | Moderate |
| **Debugging** | Excellent (trace viewer) | Excellent (time-travel) | Basic | Good |
| **CI/CD Integration** | Excellent | Excellent | Good | Good |
| **Community** | Growing rapidly | Large | Very large | Large |
| **Network Mocking** | Built-in | Built-in | Requires setup | Built-in |
| **Parallel Execution** | Native | Dashboard required | Via Grid | Manual setup |
| **Docker Support** | Official images | Community images | Official images | Official images |

### 2.2 Recommendation: Playwright

Based on our requirements, **Playwright** is the recommended framework because:

1. **WebSocket Support**: Native support for testing real-time updates (critical for video processing status)
2. **Auth0 Integration**: Can handle OAuth redirects and session management
3. **Microservices Testing**: Can test across multiple services/ports
4. **Docker/K8s Friendly**: Provides official Docker images for CI/CD
5. **Network Interception**: Can mock external services (Replicate API, YouTube)
6. **Cross-browser Testing**: Important for production reliability
7. **Modern Architecture**: Built specifically for modern web apps

## 3. Test Scenarios

### 3.1 Critical User Journeys

#### Authentication Flow
```gherkin
Feature: User Authentication
  Scenario: Successful login from landing page
    Given I am on the landing page
    When I click the "Login" button
    And I complete Auth0 authentication
    Then I should be redirected to the dashboard
    And I should see my user profile information
```

#### Video Processing Journey
```gherkin
Feature: YouTube Video Processing
  Scenario: Process YouTube video with transcription
    Given I am logged into the dashboard
    When I submit a YouTube URL for processing
    Then I should see real-time processing status updates
    And I should receive the transcription when complete
    And the video should appear in my video list
```

#### Dashboard Operations
```gherkin
Feature: Channel Management
  Scenario: Create and manage YouTube channel
    Given I am on the channels page
    When I add a new YouTube channel
    Then the channel should appear in my channel list
    And I should be able to view channel details
    And I should be able to delete the channel
```

### 3.2 Test Coverage Matrix

| Service | Test Coverage Areas |
|---------|-------------------|
| **Frontend (Landing)** | Navigation, Auth redirects |
| **API Service** | CRUD operations, WebSocket connections |
| **PostgreSQL** | Data persistence, session management |
| **Qdrant** | Vector search results |
| **Chat Copilot** | SignalR connections, chat persistence |
| **Transcription Service** | Video processing, status updates |

## 4. Technical Implementation

### 4.1 Project Structure

```
rag-widget/
├── tests/
│   ├── e2e/
│   │   ├── auth/
│   │   │   ├── login.spec.ts
│   │   │   └── logout.spec.ts
│   │   ├── video-processing/
│   │   │   ├── submit-video.spec.ts
│   │   │   ├── monitor-progress.spec.ts
│   │   │   └── view-transcription.spec.ts
│   │   ├── dashboard/
│   │   │   ├── channel-management.spec.ts
│   │   │   ├── video-list.spec.ts
│   │   │   └── chat-interface.spec.ts
│   │   ├── fixtures/
│   │   │   ├── test-data.json
│   │   │   ├── test-users.json
│   │   │   └── test-videos.json
│   │   └── support/
│   │       ├── page-objects/
│   │       │   ├── dashboard.page.ts
│   │       │   ├── login.page.ts
│   │       │   └── video-processing.page.ts
│   │       └── helpers/
│   │           ├── auth.helper.ts
│   │           └── websocket.helper.ts
│   ├── playwright.config.ts
│   └── docker-compose.test.yml
├── .github/
│   └── workflows/
│       └── e2e-tests.yml
└── package.json (updated with test scripts)
```

### 4.2 Configuration Files

#### playwright.config.ts
```typescript
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: [
    ['html'],
    ['junit', { outputFile: 'test-results/junit.xml' }],
    ['json', { outputFile: 'test-results/results.json' }]
  ],
  use: {
    baseURL: process.env.BASE_URL || 'http://localhost:3001',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
    },
  ],
  
  webServer: {
    command: 'npm run dev:test',
    url: 'http://localhost:3001',
    reuseExistingServer: !process.env.CI,
  },
});
```

#### docker-compose.test.yml
```yaml
version: '3.8'

services:
  postgres-test:
    image: postgres:14
    environment:
      POSTGRES_DB: ragwidget_test
      POSTGRES_USER: testuser
      POSTGRES_PASSWORD: testpass
    ports:
      - "5433:5432"
    volumes:
      - ./database/init.sql:/docker-entrypoint-initdb.d/init.sql
  
  api-service-test:
    build: .
    environment:
      NODE_ENV: test
      DATABASE_URL: postgresql://testuser:testpass@postgres-test:5432/ragwidget_test
      AUTH0_DOMAIN: ${AUTH0_DOMAIN}
      AUTH0_CLIENT_ID: ${AUTH0_CLIENT_ID}
      AUTH0_CLIENT_SECRET: ${AUTH0_CLIENT_SECRET}
      GCP_PUBSUB_TOPIC: test-video-processing
      GCP_PUBSUB_STATUS_TOPIC: test-video-status
    ports:
      - "3001:3001"
    depends_on:
      - postgres-test
  
  playwright:
    image: mcr.microsoft.com/playwright:v1.40.0-focal
    volumes:
      - ./tests:/tests
      - ./test-results:/test-results
    environment:
      BASE_URL: http://api-service-test:3001
      TEST_USER_EMAIL: ${TEST_USER_EMAIL}
      TEST_USER_PASSWORD: ${TEST_USER_PASSWORD}
    command: npx playwright test
    depends_on:
      - api-service-test
```

### 4.3 Example Test Implementation

#### Page Object Pattern
```typescript
// tests/e2e/support/page-objects/video-processing.page.ts
import { Page, Locator } from '@playwright/test';

export class VideoProcessingPage {
  readonly page: Page;
  readonly urlInput: Locator;
  readonly processButton: Locator;
  readonly statusIndicator: Locator;
  readonly transcriptionResult: Locator;
  
  constructor(page: Page) {
    this.page = page;
    this.urlInput = page.locator('[data-testid="youtube-url-input"]');
    this.processButton = page.locator('[data-testid="process-button"]');
    this.statusIndicator = page.locator('[data-testid="processing-status"]');
    this.transcriptionResult = page.locator('[data-testid="transcription-result"]');
  }
  
  async submitVideo(url: string) {
    await this.urlInput.fill(url);
    await this.processButton.click();
  }
  
  async waitForProcessingComplete(timeout = 300000) {
    await this.statusIndicator.waitFor({ 
      state: 'visible',
      timeout: 10000 
    });
    
    await this.page.waitForFunction(
      (selector) => {
        const element = document.querySelector(selector);
        return element?.textContent?.includes('Complete');
      },
      '[data-testid="processing-status"]',
      { timeout }
    );
  }
  
  async getTranscriptionText() {
    await this.transcriptionResult.waitFor({ state: 'visible' });
    return await this.transcriptionResult.textContent();
  }
}
```

#### Test Specification
```typescript
// tests/e2e/video-processing/submit-video.spec.ts
import { test, expect } from '@playwright/test';
import { VideoProcessingPage } from '../support/page-objects/video-processing.page';
import { loginAsTestUser } from '../support/helpers/auth.helper';

test.describe('Video Processing Flow', () => {
  let videoPage: VideoProcessingPage;
  
  test.beforeEach(async ({ page }) => {
    await loginAsTestUser(page);
    await page.goto('/dashboard/videos');
    videoPage = new VideoProcessingPage(page);
  });
  
  test('should process YouTube video end-to-end', async ({ page }) => {
    // Submit video for processing
    const testVideoUrl = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
    await videoPage.submitVideo(testVideoUrl);
    
    // Verify initial status
    await expect(videoPage.statusIndicator).toContainText('Processing started');
    
    // Monitor WebSocket updates
    await page.waitForFunction(() => {
      return window.socketMessages?.some(msg => 
        msg.type === 'status' && msg.status === 'downloading'
      );
    }, { timeout: 30000 });
    
    // Wait for completion
    await videoPage.waitForProcessingComplete();
    
    // Verify transcription
    const transcription = await videoPage.getTranscriptionText();
    expect(transcription).toBeTruthy();
    expect(transcription.length).toBeGreaterThan(100);
    
    // Verify database persistence
    await page.goto('/dashboard/videos');
    await expect(page.locator(`text="${testVideoUrl}"`)).toBeVisible();
  });
  
  test('should handle processing errors gracefully', async ({ page }) => {
    // Submit invalid video
    await videoPage.submitVideo('https://www.youtube.com/watch?v=invalid');
    
    // Wait for error
    await expect(videoPage.statusIndicator).toContainText('Error', { 
      timeout: 30000 
    });
    
    // Verify error message
    const errorMessage = page.locator('[data-testid="error-message"]');
    await expect(errorMessage).toBeVisible();
    await expect(errorMessage).toContainText('Failed to process video');
  });
});
```

## 5. Implementation Phases

### Phase 1: Foundation (Week 1-2)
- [ ] Install and configure Playwright
- [ ] Set up test environment with Docker Compose
- [ ] Create basic page objects
- [ ] Implement authentication helpers
- [ ] Write smoke tests for critical paths

### Phase 2: Core Functionality (Week 3-4)
- [ ] Video submission and processing tests
- [ ] Dashboard CRUD operation tests
- [ ] Channel management tests
- [ ] Basic error handling tests

### Phase 3: Integration Tests (Week 5-6)
- [ ] WebSocket connection tests
- [ ] Pub/Sub message flow validation
- [ ] Database persistence verification
- [ ] Vector search functionality tests

### Phase 4: Advanced Scenarios (Week 7)
- [ ] Concurrent user scenarios
- [ ] Service failure recovery tests
- [ ] Performance benchmarking
- [ ] Cross-browser compatibility

### Phase 5: CI/CD Integration (Week 8)
- [ ] GitHub Actions workflow setup
- [ ] Test reporting dashboard
- [ ] Parallel execution optimization
- [ ] Flakiness detection and retry logic

## 6. CI/CD Integration

### 6.1 GitHub Actions Workflow

```yaml
# .github/workflows/e2e-tests.yml
name: E2E Tests

on:
  pull_request:
    branches: [main]
  push:
    branches: [main]
  schedule:
    - cron: '0 2 * * *'  # Nightly runs

jobs:
  test:
    runs-on: ubuntu-latest
    
    strategy:
      matrix:
        browser: [chromium, firefox, webkit]
    
    steps:
      - uses: actions/checkout@v3
      
      - name: Setup Node.js
        uses: actions/setup-node@v3
        with:
          node-version: '18'
          cache: 'npm'
      
      - name: Install dependencies
        run: npm ci
      
      - name: Install Playwright browsers
        run: npx playwright install --with-deps ${{ matrix.browser }}
      
      - name: Start test environment
        run: docker-compose -f docker-compose.test.yml up -d
      
      - name: Wait for services
        run: npx wait-on http://localhost:3001/health -t 60000
      
      - name: Run E2E tests
        run: npx playwright test --project=${{ matrix.browser }}
        env:
          TEST_USER_EMAIL: ${{ secrets.TEST_USER_EMAIL }}
          TEST_USER_PASSWORD: ${{ secrets.TEST_USER_PASSWORD }}
      
      - name: Upload test results
        if: always()
        uses: actions/upload-artifact@v3
        with:
          name: test-results-${{ matrix.browser }}
          path: test-results/
      
      - name: Upload playwright report
        if: always()
        uses: actions/upload-artifact@v3
        with:
          name: playwright-report-${{ matrix.browser }}
          path: playwright-report/
```

## 7. Best Practices

### 7.1 Test Data Management
- Use dedicated test accounts separate from production
- Create fixtures for consistent test data
- Clean up test data after each test run
- Use environment variables for sensitive data

### 7.2 Flakiness Prevention
- Implement proper wait strategies
- Use explicit waits over arbitrary timeouts
- Retry mechanisms for network operations
- Isolate tests from external dependencies

### 7.3 Maintainability
- Follow Page Object Model pattern
- Keep tests DRY (Don't Repeat Yourself)
- Use descriptive test names
- Maintain clear test documentation

### 7.4 Performance
- Run tests in parallel where possible
- Use headed mode only for debugging
- Optimize test data setup/teardown
- Cache browser installations in CI

## 8. Success Metrics

### 8.1 Coverage Goals
- 100% coverage of critical user paths
- 80% coverage of secondary features
- All integration points tested

### 8.2 Performance Targets
- Total test suite execution < 10 minutes
- Individual test execution < 2 minutes
- Flakiness rate < 5%

### 8.3 Quality Indicators
- Reduction in production bugs by 40%
- Deployment confidence score > 90%
- Mean time to bug detection < 1 hour

## 9. Monitoring and Reporting

### 9.1 Test Reports
- HTML reports for local development
- JUnit XML for CI integration
- Custom dashboards for trends

### 9.2 Metrics to Track
- Test execution time
- Pass/fail rates by browser
- Flaky test identification
- Code coverage correlation

## 10. Training and Documentation

### 10.1 Team Training
- Playwright fundamentals workshop
- Page Object pattern training
- Test writing best practices
- Debugging techniques

### 10.2 Documentation Requirements
- Test writing guidelines
- Troubleshooting guide
- Framework architecture docs
- Example test patterns

## 11. Risk Assessment

### 11.1 Technical Risks
- **Risk**: WebSocket testing complexity
- **Mitigation**: Use Playwright's built-in WebSocket support and helper utilities

- **Risk**: Auth0 integration challenges
- **Mitigation**: Implement programmatic authentication for tests

- **Risk**: Test environment stability
- **Mitigation**: Containerize all dependencies and use health checks

### 11.2 Resource Risks
- **Risk**: Extended implementation timeline
- **Mitigation**: Prioritize critical paths first, iterate on coverage

- **Risk**: Maintenance overhead
- **Mitigation**: Invest in robust patterns and automation early

## 12. Conclusion

Implementing E2E testing with Playwright will significantly improve the quality and reliability of the RAG Widget application. The phased approach ensures quick wins while building toward comprehensive coverage. With proper implementation, we expect to see reduced bugs, faster development cycles, and increased deployment confidence.

## Appendix A: Quick Start Commands

```bash
# Install Playwright
npm install -D @playwright/test

# Install browsers
npx playwright install

# Run tests
npx playwright test

# Run specific test file
npx playwright test tests/e2e/auth/login.spec.ts

# Run tests in headed mode
npx playwright test --headed

# Open test report
npx playwright show-report

# Generate code
npx playwright codegen http://localhost:3001

# Debug tests
npx playwright test --debug
```

## Appendix B: Useful Resources

- [Playwright Documentation](https://playwright.dev)
- [E2E Testing Best Practices](https://testautomationu.applitools.com/e2e-web-test-patterns/)
- [Page Object Model Pattern](https://playwright.dev/docs/pom)
- [WebSocket Testing Guide](https://playwright.dev/docs/network#websockets)
- [Auth0 Testing Strategies](https://auth0.com/docs/troubleshoot/testing)