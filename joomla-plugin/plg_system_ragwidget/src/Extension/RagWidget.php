<?php

namespace RagWidget\Plugin\System\RagWidget\Extension;

defined('_JEXEC') or die;

use Joomla\CMS\Plugin\CMSPlugin;
use Joomla\Event\SubscriberInterface;

final class RagWidget extends CMSPlugin implements SubscriberInterface
{
    protected $autoloadLanguage = true;

    public static function getSubscribedEvents(): array
    {
        return [
            'onBeforeCompileHead' => 'injectWidget',
        ];
    }

    public function injectWidget(): void
    {
        $app = $this->getApplication();

        // Only inject on frontend site
        if (!$app->isClient('site')) {
            return;
        }

        // Get configuration
        $widgetId = $this->params->get('widget_id', '');
        $apiKey = $this->params->get('api_key', '');

        // Skip if not configured
        if (empty($widgetId) || empty($apiKey)) {
            return;
        }

        $document = $app->getDocument();
        $wa = $document->getWebAssetManager();

        // Register the extension's assets
        $wa->getRegistry()->addExtensionRegistryFile('plg_system_ragwidget');

        // Use the widget script
        $wa->useScript('plg_system_ragwidget.widget');
        $wa->useScript('plg_system_ragwidget.init');

        // Build configuration object
        $config = [
            'widgetId'      => htmlspecialchars($widgetId, ENT_QUOTES, 'UTF-8'),
            'apiKey'        => $apiKey,
            'apiUrl'        => $this->params->get('api_url', 'https://api.ragwidget.com'),
            'position'      => $this->params->get('position', 'bottom-right'),
            'primaryColor'  => $this->params->get('primary_color', '#3B82F6'),
            'showPoweredBy' => (bool) $this->params->get('show_powered_by', true),
        ];

        // Add optional overrides
        $customGreeting = $this->params->get('custom_greeting', '');
        if (!empty($customGreeting)) {
            $config['greeting'] = htmlspecialchars($customGreeting, ENT_QUOTES, 'UTF-8');
        }

        $customPlaceholder = $this->params->get('custom_placeholder', '');
        if (!empty($customPlaceholder)) {
            $config['placeholder'] = htmlspecialchars($customPlaceholder, ENT_QUOTES, 'UTF-8');
        }

        // Pass configuration to JavaScript
        $document->addScriptOptions('ragwidget', $config);
    }
}
