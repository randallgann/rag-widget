import sequelize from './src/config/db';
import ChatMessage from './src/db/models/ChatMessage';
import ChatSession from './src/db/models/ChatSession';

async function testChatMessages() {
  try {
    // Connect to database
    await sequelize.authenticate();
    console.log('Database connected successfully');

    // Enable SQL logging
    const originalLogging = sequelize.options.logging;
    sequelize.options.logging = (sql: string) => {
      console.log('\n[SQL QUERY]:', sql, '\n');
    };

    // Query chat messages
    console.log('\n=== Fetching Chat Messages ===\n');
    const messages = await ChatMessage.findAll({
      limit: 10,
      order: [['timestamp', 'DESC']],
      raw: true
    });

    console.log('\n=== Chat Messages Found ===');
    console.log(`Total messages: ${messages.length}`);
    
    messages.forEach((msg: any, index: number) => {
      console.log(`\nMessage ${index + 1}:`);
      console.log(`  ID: ${msg.id}`);
      console.log(`  Author Role (DB): ${msg.author_role}`);
      console.log(`  Author Role (Model): ${msg.authorRole}`);
      console.log(`  Content: ${msg.content.substring(0, 50)}...`);
      console.log(`  Session ID: ${msg.chat_session_id}`);
      console.log(`  External ID: ${msg.external_message_id}`);
      console.log(`  Timestamp: ${msg.timestamp}`);
    });

    // Check for any messages with specific roles
    console.log('\n=== Author Role Distribution ===');
    const roleCount = await ChatMessage.findAll({
      attributes: [
        ['author_role', 'role'],
        [sequelize.fn('COUNT', sequelize.col('id')), 'count']
      ],
      group: ['author_role'],
      raw: true
    });

    roleCount.forEach((rc: any) => {
      console.log(`  ${rc.role}: ${rc.count} messages`);
    });

    // Check a specific session if exists
    const sessions = await ChatSession.findAll({
      limit: 1,
      order: [['lastMessageAt', 'DESC']]
    });

    if (sessions.length > 0) {
      const sessionId = sessions[0].id;
      console.log(`\n=== Messages for Session ${sessionId} ===`);
      
      const sessionMessages = await ChatMessage.findAll({
        where: { chatSessionId: sessionId },
        order: [['timestamp', 'ASC']],
        limit: 5,
        raw: true
      });

      sessionMessages.forEach((msg: any, index: number) => {
        console.log(`\n  Message ${index + 1}:`);
        console.log(`    Author Role: ${msg.author_role}`);
        console.log(`    Content: ${msg.content.substring(0, 100)}...`);
      });
    }

    // Restore original logging
    sequelize.options.logging = originalLogging;

  } catch (error) {
    console.error('Error:', error);
  } finally {
    await sequelize.close();
  }
}

// Run the test
testChatMessages();