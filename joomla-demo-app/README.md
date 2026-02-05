# Joomla Demo App

A Docker-based Joomla 5.x test environment for developing and testing the RAG Widget Joomla plugin.

## Quick Start

```bash
# Start Joomla and MariaDB
docker compose up -d

# Wait for containers to be healthy
docker compose ps

# Open Joomla in browser
open http://localhost:8080
```

## Initial Joomla Setup

On first run, you'll need to complete the Joomla installation wizard:

1. Open http://localhost:8080
2. Select your language and click **Setup Login Data**
3. Fill in the site details:
   - **Site Name**: RAG Widget Test Site
   - **Admin Email**: admin@example.com
   - **Admin Username**: admin
   - **Admin Password**: admin123
4. Database configuration (pre-filled if using defaults):
   - **Database Type**: MySQLi
   - **Host**: db
   - **Username**: joomla
   - **Password**: joomla_password
   - **Database Name**: joomla
5. Click **Install Joomla**

## Installing the RAG Widget Plugin

### Option 1: Upload via Admin Panel

1. Build the plugin (if not already built):
   ```bash
   cd ../joomla-plugin
   ./build.sh
   ```

2. Log in to Joomla Administrator: http://localhost:8080/administrator
   - Username: admin
   - Password: admin123

3. Go to **System → Install → Extensions**

4. Upload the ZIP file from `../joomla-plugin/dist/plg_system_ragwidget_v1.0.0.zip`

### Option 2: Install from Mounted Volume

The plugin dist folder is mounted at `/var/www/html/tmp/ragwidget-plugin` inside the container.

1. Log in to Joomla Administrator
2. Go to **System → Install → Extensions**
3. Click the **Install from Folder** tab
4. Enter: `/var/www/html/tmp/ragwidget-plugin`
5. Click **Check and Install**

Note: You'll need to extract the ZIP first or install directly from the ZIP path.

## Configuring the Plugin

1. Go to **System → Manage → Plugins**
2. Search for "RAG Chat Widget"
3. Click to edit the plugin
4. Configure:
   - **Widget ID**: Your widget ID from the dashboard
   - **API Key**: Your API key (starts with `rw_live_`)
   - **API URL**: Your API server URL (e.g., `http://host.docker.internal:3001` for local dev)
5. Set **Status** to **Enabled**
6. Click **Save & Close**

## Testing the Widget

1. Visit the frontend: http://localhost:8080
2. The chat widget should appear in the bottom-right corner
3. Add `?ragwidget_debug=1` to see debug messages in the console

## Development Workflow

### Rebuilding the Plugin

```bash
# Rebuild plugin
cd ../joomla-plugin
./build.sh

# The new ZIP is automatically available in the mounted volume
```

### Viewing Logs

```bash
# Joomla/Apache logs
docker compose logs -f joomla

# Database logs
docker compose logs -f db
```

### Accessing the Container

```bash
# Shell into Joomla container
docker compose exec joomla bash

# Check plugin files
ls -la /var/www/html/plugins/system/ragwidget/
```

### Database Access (Optional)

Start phpMyAdmin for database management:

```bash
docker compose --profile tools up -d phpmyadmin
open http://localhost:8081
```

## Cleanup

```bash
# Stop containers (preserves data)
docker compose down

# Stop and remove all data (fresh start)
docker compose down -v
```

## Troubleshooting

### "Connection refused" to API

When testing with a local API server, use `host.docker.internal` instead of `localhost`:
- API URL: `http://host.docker.internal:3001`

### Plugin not loading

1. Check if the plugin is enabled in Plugins list
2. Check browser console for JavaScript errors
3. Verify the Widget ID and API Key are correct
4. Check Joomla's error logs: `docker compose logs joomla`

### Database connection issues

```bash
# Check if database is healthy
docker compose ps

# If unhealthy, check logs
docker compose logs db

# Reset database (warning: loses all data)
docker compose down -v
docker compose up -d
```

## Port Reference

| Service    | Port | URL                          |
|------------|------|------------------------------|
| Joomla     | 8080 | http://localhost:8080        |
| Admin      | 8080 | http://localhost:8080/administrator |
| phpMyAdmin | 8081 | http://localhost:8081        |
| MariaDB    | 3306 | (internal only)              |
