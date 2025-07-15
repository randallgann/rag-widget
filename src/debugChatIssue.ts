// Debug script to test chat message handling
import { chatService } from './services/chat';
import { configService } from './services/configService';

async function debugChatMessages() {
  try {
    console.log('=== DEBUGGING CHAT MESSAGES ===');
    
    // Get config
    const config = await configService.getChatConfig();
    console.log('Chat API URL:', config.chatApiUrl);
    chatService.setApiUrl(config.chatApiUrl);
    
    // Test data
    const testMessages = [
      {
        id: '1',
        chatId: 'test-chat',
        role: 'user' as const,
        content: 'Hello',
        createdOn: '2025-01-08T10:00:00Z',
        timestamp: '2025-01-08T10:00:00Z'
      },
      {
        id: '2',
        chatId: 'test-chat',
        role: 'bot' as const,
        content: 'Hi there!',
        createdOn: '2025-01-08T10:01:00Z',
        timestamp: '2025-01-08T10:01:00Z'
      },
      {
        id: '3',
        chatId: 'test-chat',
        role: 'user' as const,
        content: 'How are you?',
        createdOn: '2025-01-08T10:02:00Z',
        timestamp: '2025-01-08T10:02:00Z'
      }
    ];
    
    console.log('\n1. Testing message conversion:');
    testMessages.forEach(msg => {
      const timestamp = new Date(msg.createdOn);
      console.log(`Message ${msg.id}:`);
      console.log(`  - Role: ${msg.role} → ${msg.role === 'user' ? 'user' : 'assistant'}`);
      console.log(`  - CreatedOn: ${msg.createdOn}`);
      console.log(`  - Parsed timestamp: ${timestamp}`);
      console.log(`  - Valid date? ${!isNaN(timestamp.getTime())}`);
      console.log(`  - Formatted time: ${timestamp.toLocaleTimeString()}`);
    });
    
    console.log('\n2. Testing sort order:');
    const sorted = [...testMessages].sort((a, b) => 
      new Date(a.createdOn).getTime() - new Date(b.createdOn).getTime()
    );
    console.log('Sorted IDs:', sorted.map(m => m.id).join(', '));
    
    console.log('\n3. Testing reverse sort (newest first):');
    const reverseSorted = [...testMessages].sort((a, b) => 
      new Date(b.createdOn).getTime() - new Date(a.createdOn).getTime()
    );
    console.log('Reverse sorted IDs:', reverseSorted.map(m => m.id).join(', '));
    
  } catch (error) {
    console.error('Debug error:', error);
  }
}

// Run the debug script
debugChatMessages();