/**
 * RAG Widget Loader
 * Dynamically loads the widget script from the configured API URL
 */
(function() {
    'use strict';

    // Get configuration from Joomla
    var config = Joomla.getOptions('ragwidget');

    if (!config || !config.apiUrl) {
        console.error('[RAG Widget] Configuration missing. Please configure the plugin in Joomla admin.');
        return;
    }

    // Build the widget script URL from the configured API URL
    var apiUrl = config.apiUrl.replace(/\/$/, ''); // Remove trailing slash
    var scriptUrl = apiUrl + '/widget-embed/rag-widget.umd.js';

    // Create and append the script element
    var script = document.createElement('script');
    script.src = scriptUrl;
    script.defer = true;
    script.crossOrigin = 'anonymous';

    script.onerror = function() {
        console.error('[RAG Widget] Failed to load widget script from: ' + scriptUrl);
    };

    document.head.appendChild(script);
})();
