# RAG Chat Widget for Joomla

Embed the RAG Chat Widget on your Joomla website to provide AI-powered conversations with your visitors.

## Requirements

- Joomla 4.x or 5.x
- PHP 7.4 or higher
- A RAG Widget account with an active Widget ID and API Key

## Installation

1. Download the latest `plg_system_ragwidget_vX.X.X.zip` from the releases
2. In Joomla Administrator, go to **System → Install → Extensions**
3. Upload the ZIP file and click **Upload & Install**
4. Go to **System → Manage → Plugins**
5. Search for "RAG Chat Widget" and click to edit
6. Enter your **Widget ID** and **API Key** from your RAG Widget dashboard
7. Enable the plugin and save

## Configuration

### Basic Settings

| Setting | Description |
|---------|-------------|
| Widget ID | Your unique Widget ID from the RAG Widget dashboard |
| API Key | Your API key (starts with `rw_live_`) |
| API URL | The API endpoint (default: https://api.ragwidget.com) |

### Appearance

| Setting | Description |
|---------|-------------|
| Widget Position | Where the chat button appears (bottom-right, bottom-left, etc.) |
| Primary Color | The main color for the widget button and header |
| Show 'Powered by' | Display the RAG Widget attribution footer |

### Advanced

| Setting | Description |
|---------|-------------|
| Custom Greeting | Override the default greeting message |
| Custom Placeholder | Override the input field placeholder text |

## Building from Source

To build the plugin package from source:

```bash
cd joomla-plugin
./build.sh
```

This creates a ZIP file in the `dist/` directory ready for installation.

## Troubleshooting

### Widget doesn't appear

1. Ensure the plugin is **Enabled** in the Plugins list
2. Check that Widget ID and API Key are correctly entered
3. Open browser Developer Tools (F12) and check the Console for errors
4. Add `?ragwidget_debug=1` to your URL to see debug messages

### "Domain not whitelisted" error

Your website domain needs to be added to the allowed domains in your RAG Widget dashboard:

1. Log in to your RAG Widget dashboard
2. Go to your Widget settings
3. Add your domain (e.g., `example.com`) to the allowed domains list

### Content Security Policy (CSP) Issues

If your Joomla site uses strict CSP headers, add these directives:

```
script-src: 'self' https://your-api-server.com;
connect-src: 'self' https://your-api-server.com;
style-src: 'self' 'unsafe-inline';
```

### Widget script not loading

Verify that:
1. The API URL is correctly configured
2. Your server can reach the API endpoint
3. There are no network/firewall blocks

## File Structure

```
plg_system_ragwidget/
├── ragwidget.xml           # Joomla manifest file
├── services/
│   └── provider.php        # Joomla 4/5 service provider
├── src/
│   └── Extension/
│       └── RagWidget.php   # Main plugin class
├── language/
│   └── en-GB/
│       ├── plg_system_ragwidget.ini
│       └── plg_system_ragwidget.sys.ini
└── media/
    ├── joomla.asset.json   # Web Asset Manager definitions
    └── js/
        ├── rag-widget-loader.js  # Loads widget from API
        └── ragwidget-init.js     # Initializes widget
```

## How It Works

1. The plugin registers with Joomla's `onBeforeCompileHead` event
2. On frontend pages, it registers the widget scripts via Web Asset Manager
3. The loader script dynamically loads the widget from your configured API URL
4. The init script reads configuration from Joomla and initializes the widget
5. The widget appears as a floating chat button on your site

## Support

- Documentation: https://docs.ragwidget.com
- Support: support@ragwidget.com
- Issues: https://github.com/your-org/rag-widget/issues

## License

GNU General Public License version 2 or later
