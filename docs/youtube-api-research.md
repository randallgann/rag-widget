# YouTube API Research - Trending Videos & Engagement Tracking

## Overview
This document summarizes the available YouTube API endpoints and capabilities for tracking trending videos and engagement metrics, particularly for discovering videos gaining traction in specific categories and locations.

## Current Implementation
The application currently uses these YouTube Data API v3 endpoints:

### 1. Channels API
- **GET /channels**
  - By ID: `?part=snippet,statistics&id={channelId}`
  - By Handle: `?part=snippet,statistics&forHandle={handle}`
  - Retrieves: title, description, thumbnail, subscriber/video/view counts

### 2. Search API
- **GET /search**
  - Channel videos: `?part=snippet&channelId={channelId}&type=video&maxResults={max}&order=date`
  - Channel search: `?part=snippet&q={query}&type=channel&maxResults=1`

### 3. Videos API
- **GET /videos**
  - `?part=snippet,contentDetails,statistics&id={videoIds}`
  - Fetches: duration, view count, like count, metadata (batched up to 50 videos)

## Additional API Capabilities for Trend Analysis

### 1. Advanced Search Parameters
The Search API supports powerful filtering options:

- **regionCode**: Filter by country (US, GB, JP, etc.)
- **publishedAfter/publishedBefore**: Time-based filtering (RFC 3339 format)
- **videoCategoryId**: Filter by category (e.g., 10=Music, 19=Travel)
- **order**: Sort by date, rating, relevance, title, videoCount, viewCount
- **location + locationRadius**: Geographic search (lat/long + radius)
- **videoDuration**: short (<4min), medium (4-20min), long (>20min)

### 2. Enhanced Video Statistics
The `statistics` part provides engagement metrics:
- **viewCount**: Total views
- **likeCount**: Engagement indicator
- **commentCount**: Community engagement
- **favoriteCount**: Saved by users

### 3. Trending/Popular Videos
- **Endpoint**: `videos.list` with `chart=mostPopular`
- **Important Note**: As of July 2025, this returns Music, Movies, and Gaming charts (not general trending)
- Can combine with `regionCode` and `videoCategoryId`

### 4. Video Categories
Get available categories by region:
```
GET /videoCategories?part=snippet&regionCode=US
```

Common categories:
- Music (10)
- Entertainment (24)
- News & Politics (25)
- Education (27)
- Science & Technology (28)

## Use Case: Dallas Real Estate Trend Tracking

### Search Strategy
```
GET /search
?q=dallas real estate OR dallas tx homes OR dfw property
&type=video
&publishedAfter=2025-01-01T00:00:00Z
&order=viewCount
&videoDuration=medium
&maxResults=50
```

### Geographic Filtering
```
&location=32.7767,-96.7970  // Dallas coordinates
&locationRadius=50mi
```

### Implementation Approach

1. **Discovery Phase**
   - Use Search API with category/location filters
   - Query multiple related keywords
   - Filter by recent publish dates

2. **Initial Metrics Collection**
   - Fetch video statistics for baseline
   - Store: videoId, viewCount, likeCount, commentCount, publishedAt

3. **Tracking & Analysis**
   - Poll videos periodically (e.g., every 6 hours)
   - Calculate growth metrics:
     - View velocity (views/hour)
     - Engagement rate (likes+comments/views)
     - Growth acceleration

4. **Ranking Algorithm**
   ```
   Score = (viewGrowthRate × 0.4) + 
           (engagementRate × 0.3) + 
           (commentGrowthRate × 0.3)
   ```

5. **Alert Thresholds**
   - Flag videos exceeding 1000 views/hour growth
   - Alert on engagement rate > 5%
   - Track videos with accelerating growth patterns

## YouTube Analytics API (Additional Capabilities)

For deeper insights, the Analytics API provides:
- **Real-time estimates** of view activity
- **Historical data** and trends
- **Audience retention** metrics
- **Traffic sources** (search, suggested, external)
- **Demographics** (age, gender, geography)
- **Watch time** metrics

**Note**: Analytics API requires OAuth authentication and only works for channels you own.

## API Quotas and Limits

- **Daily Quota**: 10,000 units per Google Cloud project
- **Cost per operation**:
  - search.list: 100 units
  - videos.list: 1 unit
  - channels.list: 1 unit
- **Batch limits**: 50 video IDs per videos.list request
- **Rate limiting**: Implement 300ms delays between requests

## Recommended Database Schema for Trend Tracking

```sql
-- Video tracking table
CREATE TABLE video_trends (
  id SERIAL PRIMARY KEY,
  video_id VARCHAR(20) UNIQUE NOT NULL,
  title TEXT,
  channel_id VARCHAR(30),
  published_at TIMESTAMP,
  category_id INTEGER,
  initial_view_count INTEGER,
  initial_like_count INTEGER,
  initial_comment_count INTEGER,
  discovered_at TIMESTAMP DEFAULT NOW()
);

-- Metrics snapshots
CREATE TABLE video_metrics (
  id SERIAL PRIMARY KEY,
  video_id VARCHAR(20) REFERENCES video_trends(video_id),
  view_count INTEGER,
  like_count INTEGER,
  comment_count INTEGER,
  snapshot_at TIMESTAMP DEFAULT NOW(),
  view_growth_rate DECIMAL(10,2),
  engagement_rate DECIMAL(5,2)
);

-- Trending alerts
CREATE TABLE trending_alerts (
  id SERIAL PRIMARY KEY,
  video_id VARCHAR(20) REFERENCES video_trends(video_id),
  alert_type VARCHAR(50),
  threshold_value DECIMAL(10,2),
  created_at TIMESTAMP DEFAULT NOW()
);
```

## Future Enhancement Opportunities

1. **Multi-keyword Tracking**: Monitor multiple search terms simultaneously
2. **Competitor Analysis**: Track specific channels in your niche
3. **Sentiment Analysis**: Analyze comment sentiment using YouTube comment threads API
4. **Thumbnail Analysis**: Use thumbnail URLs to identify visual trends
5. **Cross-platform Integration**: Combine with social media APIs for broader trend detection

## Important Considerations

1. **API Key Security**: Never expose API keys in frontend code
2. **Rate Limiting**: Implement proper delays and error handling
3. **Data Freshness**: YouTube statistics may have delays (not real-time)
4. **Cost Management**: Monitor quota usage to avoid service interruptions
5. **Terms of Service**: Comply with YouTube API Services Terms of Service

## References

- [YouTube Data API v3 Documentation](https://developers.google.com/youtube/v3/docs)
- [YouTube Analytics API Documentation](https://developers.google.com/youtube/analytics)
- [API Quota Calculator](https://developers.google.com/youtube/v3/getting-started#quota)