/**
 * RAG Widget Joomla Initialization Script
 * Initializes the vanilla JavaScript chat widget with Joomla configuration
 */
(function() {
    'use strict';

    var ERROR_MESSAGES = {
        NOT_CONFIGURED: 'RAG Widget: Plugin not configured. Please set Widget ID and API Key in plugin settings.',
        LIBRARY_NOT_LOADED: 'RAG Widget: Widget library failed to load. Check your network connection.',
        INIT_FAILED: 'RAG Widget: Initialization failed.'
    };

    function logError(message, details) {
        console.error('[RAG Widget]', message, details || '');
    }

    function logInfo(message) {
        if (window.location.search.includes('ragwidget_debug=1')) {
            console.info('[RAG Widget]', message);
        }
    }

    function initRagWidget() {
        logInfo('Initializing...');

        // Get configuration from Joomla
        var config = Joomla.getOptions('ragwidget');

        if (!config || !config.widgetId || !config.apiKey) {
            logError(ERROR_MESSAGES.NOT_CONFIGURED);
            return;
        }

        logInfo('Configuration loaded: widgetId=' + config.widgetId.substring(0, 8) + '...');

        // Check if widget library is loaded
        if (typeof window.RAGChatWidget === 'undefined') {
            logError(ERROR_MESSAGES.LIBRARY_NOT_LOADED);
            return;
        }

        logInfo('Widget library loaded');

        // Initialize the widget
        try {
            window.RAGChatWidget.init({
                widgetId: config.widgetId,
                apiKey: config.apiKey,
                apiBaseUrl: config.apiUrl,
                position: config.position,
                primaryColor: config.primaryColor,
                showPoweredBy: config.showPoweredBy,
                greeting: config.greeting,
                placeholder: config.placeholder,
                onReady: function() {
                    logInfo('Widget ready');
                },
                onError: function(error) {
                    logError('Widget error:', error);
                },
                onOpen: function() {
                    logInfo('Widget opened');
                },
                onClose: function() {
                    logInfo('Widget closed');
                }
            });

            logInfo('Widget initialized successfully');
        } catch (error) {
            logError(ERROR_MESSAGES.INIT_FAILED, error);
        }
    }

    // Handle script load failures
    window.addEventListener('error', function(e) {
        if (e.target && e.target.tagName === 'SCRIPT' &&
            e.target.src && e.target.src.includes('rag-widget')) {
            logError(ERROR_MESSAGES.LIBRARY_NOT_LOADED, 'Script URL: ' + e.target.src);
        }
    }, true);

    // Wait for widget library to load then initialize
    function waitForWidget() {
        if (typeof window.RAGChatWidget !== 'undefined') {
            initRagWidget();
        } else {
            // Check again after a short delay (widget script may still be loading)
            setTimeout(waitForWidget, 100);
        }
    }

    // Initialize when DOM is ready
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function() {
            // Give the loader script time to add the widget script
            setTimeout(waitForWidget, 100);
        });
    } else {
        setTimeout(waitForWidget, 100);
    }
})();
