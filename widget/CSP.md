# Content Security Policy (CSP) Configuration

If your site enforces a strict Content Security Policy, you will need to allow specific directives for the chat widget to function correctly. This guide covers the required and optional CSP directives along with copy-paste examples for common frameworks.

## Required Directives

| Directive | Required Value | Reason |
|-----------|---------------|--------|
| `script-src` | URL of the host serving the widget JS bundle | The widget JavaScript must be loaded and executed on the page. |
| `style-src` | `'unsafe-inline'` | The widget sets a small number of CSS custom properties on its root element at runtime (e.g., `--rag-primary-color`, `--rag-header-gradient-end`). All visual styling has been migrated to a bundled CSS file, so the inline style surface is minimal -- only CSS variable values, not arbitrary styles. `'unsafe-inline'` is still required for this root-level custom property injection. |
| `connect-src` | Your widget API base URL (the `apiBaseUrl` prop value) | The widget makes HTTP requests for configuration, session creation, and uses Server-Sent Events (SSE) for streaming responses. |

## Optional Directives

| Directive | When Required | Reason |
|-----------|--------------|--------|
| `img-src` | Only if `homeView.logoUrl` is configured | The home view can display a logo image. If you do not use the home view logo, this directive is not needed. |
| `font-src` | Not required | The widget uses system fonts only and does not load any external font files. |

## Copy-Paste Examples

Replace `https://cdn.example.com` with the URL where your widget bundle is hosted, and `https://api.example.com` with your `apiBaseUrl` prop value.

### HTML Meta Tag

```html
<meta http-equiv="Content-Security-Policy" content="
  default-src 'self';
  script-src 'self' https://cdn.example.com;
  style-src 'self' 'unsafe-inline';
  connect-src 'self' https://api.example.com;
">
```

### Nginx Header

```nginx
add_header Content-Security-Policy "default-src 'self'; script-src 'self' https://cdn.example.com; style-src 'self' 'unsafe-inline'; connect-src 'self' https://api.example.com;";
```

### Next.js (next.config.js)

```js
/** @type {import('next').NextConfig} */
const nextConfig = {
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: [
              "default-src 'self'",
              "script-src 'self' https://cdn.example.com",
              "style-src 'self' 'unsafe-inline'",
              "connect-src 'self' https://api.example.com",
            ].join('; '),
          },
        ],
      },
    ];
  },
};

module.exports = nextConfig;
```

### Gatsby (gatsby-config.js)

Using the `gatsby-plugin-csp` plugin:

```js
module.exports = {
  plugins: [
    {
      resolve: 'gatsby-plugin-csp',
      options: {
        mergeDefaultDirectives: true,
        directives: {
          'script-src': "'self' https://cdn.example.com",
          'style-src': "'self' 'unsafe-inline'",
          'connect-src': "'self' https://api.example.com",
        },
      },
    },
  ],
};
```

Alternatively, use the HTML meta tag approach shown above in your `gatsby-ssr.js` file.

## Troubleshooting

### "Refused to apply inline style"

Add `'unsafe-inline'` to your `style-src` directive. The widget applies a small set of CSS custom properties (color variables) on its root element at runtime. The attack surface is minimal -- only CSS variable values are injected, not arbitrary style declarations.

```
style-src 'self' 'unsafe-inline';
```

### "Refused to connect to ..."

Add your API base URL to the `connect-src` directive. This is the same URL you pass as the `apiBaseUrl` prop to the widget.

```
connect-src 'self' https://api.example.com;
```

### "Refused to load the script ..."

Add the URL where the widget bundle is hosted to your `script-src` directive.

```
script-src 'self' https://cdn.example.com;
```

### "Refused to load the image ..."

If you are using the `homeView.logoUrl` configuration, add the image source domain to your `img-src` directive.

```
img-src 'self' https://your-logo-host.example.com;
```
