import { QueryInterface, DataTypes } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  // Create ENUM types first
  await queryInterface.sequelize.query(`
    DO $$ BEGIN
      CREATE TYPE ai_provider_enum AS ENUM ('openai', 'google', 'anthropic', 'xai');
    EXCEPTION
      WHEN duplicate_object THEN null;
    END $$;
  `);

  await queryInterface.sequelize.query(`
    DO $$ BEGIN
      CREATE TYPE key_validation_status_enum AS ENUM ('valid', 'invalid', 'pending', 'expired');
    EXCEPTION
      WHEN duplicate_object THEN null;
    END $$;
  `);

  // Create user_api_keys table
  await queryInterface.createTable('user_api_keys', {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    user_id: {
      type: DataTypes.UUID,
      allowNull: false,
      references: {
        model: 'users',
        key: 'id',
      },
      onDelete: 'CASCADE',
    },
    provider: {
      type: DataTypes.STRING(50),
      allowNull: false,
    },
    encrypted_key: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    key_name: {
      type: DataTypes.STRING(100),
      defaultValue: 'default',
    },
    is_active: {
      type: DataTypes.BOOLEAN,
      defaultValue: true,
    },
    last_validated_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    validation_status: {
      type: DataTypes.STRING(20),
      defaultValue: 'pending',
    },
    created_at: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
    },
    updated_at: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
    },
  });

  // Add unique constraint
  await queryInterface.addConstraint('user_api_keys', {
    fields: ['user_id', 'provider', 'key_name'],
    type: 'unique',
    name: 'unique_user_provider_name',
  });

  // Add indexes
  await queryInterface.addIndex('user_api_keys', ['user_id', 'provider', 'is_active'], {
    name: 'idx_user_api_keys_user_provider',
  });

  await queryInterface.addIndex('user_api_keys', ['validation_status', 'last_validated_at'], {
    name: 'idx_user_api_keys_validation',
  });

  // Create api_key_audit_log table
  await queryInterface.createTable('api_key_audit_log', {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    user_id: {
      type: DataTypes.UUID,
      allowNull: false,
      references: {
        model: 'users',
        key: 'id',
      },
      onDelete: 'CASCADE',
    },
    action: {
      type: DataTypes.STRING(50),
      allowNull: false,
    },
    provider: {
      type: DataTypes.STRING(50),
      allowNull: true,
    },
    ip_address: {
      type: 'INET',
      allowNull: true,
    },
    user_agent: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    created_at: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
    },
  });

  // Add index for audit log
  await queryInterface.addIndex('api_key_audit_log', ['user_id', 'created_at'], {
    name: 'idx_api_key_audit_user',
  });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  // Drop tables
  await queryInterface.dropTable('api_key_audit_log');
  await queryInterface.dropTable('user_api_keys');

  // Drop ENUM types
  await queryInterface.sequelize.query('DROP TYPE IF EXISTS key_validation_status_enum CASCADE;');
  await queryInterface.sequelize.query('DROP TYPE IF EXISTS ai_provider_enum CASCADE;');
}
