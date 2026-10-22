import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';

// Subscription status enum matching database
export type SubscriptionStatus = 'none' | 'active' | 'past_due' | 'canceled' | 'unpaid' | 'incomplete' | 'paused' | 'payment_required';

// Migration 018 (T3): 'x402_payer' = the shadow user of a wallet that paid through the x402 rail
export type UserKind = 'person' | 'x402_payer';

interface UserAttributes {
  id: string;
  email: string;
  name: string;
  auth0Id: string;
  lastLogin: Date | null;
  role: 'admin' | 'user';
  productSurface: 'creator' | 'studio';
  userKind: UserKind;
  preferences: object;
  picture: string | null;
  isActive: boolean;
  // Billing fields
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  subscriptionPlanId: string | null;
  subscriptionStatus: SubscriptionStatus;
  tokenBalance: number;
  trialTokensRemaining: number;
  /** The prepaid wallet in USD micros (Issue #34); tokenBalance/trialTokensRemaining are no longer read. */
  balanceUsdMicros: number;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  createdAt: Date;
  updatedAt: Date;
}

// These are all the attributes that can be null/undefined when creating a new instance
interface UserCreationAttributes extends Optional<UserAttributes, 'id' | 'createdAt' | 'updatedAt' | 'lastLogin' | 'preferences' | 'picture' | 'stripeCustomerId' | 'stripeSubscriptionId' | 'subscriptionPlanId' | 'tokenBalance' | 'subscriptionStatus' | 'trialTokensRemaining' | 'balanceUsdMicros' | 'currentPeriodStart' | 'currentPeriodEnd' | 'cancelAtPeriodEnd' | 'productSurface' | 'userKind'> {}

class User extends Model<UserAttributes, UserCreationAttributes> implements UserAttributes {
  public id!: string;
  public email!: string;
  public name!: string;
  public auth0Id!: string;
  public lastLogin!: Date | null;
  public role!: 'admin' | 'user';
  public productSurface!: 'creator' | 'studio';
  public userKind!: UserKind;
  public preferences!: object;
  public picture!: string | null;
  public isActive!: boolean;
  // Billing fields
  public stripeCustomerId!: string | null;
  public stripeSubscriptionId!: string | null;
  public subscriptionPlanId!: string | null;
  public subscriptionStatus!: SubscriptionStatus;
  public tokenBalance!: number;
  public trialTokensRemaining!: number;
  public balanceUsdMicros!: number;
  public currentPeriodStart!: Date | null;
  public currentPeriodEnd!: Date | null;
  public cancelAtPeriodEnd!: boolean;
  public createdAt!: Date;
  public updatedAt!: Date;

  // Define associations
  static associate(models: any) {
    User.hasMany(models.Channel, {
      foreignKey: 'userId',
      as: 'channels'
    });
    User.hasMany(models.ChatSession, {
      foreignKey: 'userId',
      as: 'chatSessions'
    });
    // KC-16: widget ownership was query-by-column only until now — Widget.belongsTo(User)
    // existed but the inverse did not, so `user.getWidgets()` / `include: 'widgets'` were
    // both unavailable.
    User.hasMany(models.Widget, {
      foreignKey: 'userId',
      as: 'widgets'
    });
    // KC-16: every knowledge namespace this user owns. UNIQUE is on (user_id, context_id),
    // so this association IS the tenant boundary of the registry.
    User.hasMany(models.KnowledgeContext, {
      foreignKey: 'userId',
      as: 'knowledgeContexts'
    });
  }
}

User.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    email: {
      type: DataTypes.STRING,
      allowNull: false,
      unique: true,
      validate: {
        isEmail: true,
      },
    },
    name: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    auth0Id: {
      type: DataTypes.STRING,
      allowNull: false,
      unique: true,
      field: 'auth0_id' // Map to snake_case column name in database
    },
    lastLogin: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'last_login' // Map to snake_case column name in database
    },
    role: {
      type: DataTypes.ENUM('admin', 'user'),
      defaultValue: 'user',
    },
    productSurface: {
      type: DataTypes.ENUM('creator', 'studio'),
      defaultValue: 'studio',
      allowNull: false,
      field: 'product_surface',
    },
    // Migration 018. VARCHAR(16) + CHECK, not a Postgres enum — see Channel.kind.
    userKind: {
      type: DataTypes.STRING(16),
      allowNull: false,
      defaultValue: 'person',
      field: 'user_kind',
    },
    preferences: {
      type: DataTypes.JSONB,
      defaultValue: {},
    },
    picture: {
      type: DataTypes.STRING,
      allowNull: true,
      field: 'picture' // Map to snake_case column name in database
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      defaultValue: true,
      field: 'is_active' // Map to snake_case column name in database
    },
    // Billing fields
    stripeCustomerId: {
      type: DataTypes.STRING,
      allowNull: true,
      field: 'stripe_customer_id'
    },
    stripeSubscriptionId: {
      type: DataTypes.STRING,
      allowNull: true,
      field: 'stripe_subscription_id'
    },
    subscriptionPlanId: {
      type: DataTypes.UUID,
      allowNull: true,
      field: 'subscription_plan_id'
    },
    subscriptionStatus: {
      type: DataTypes.STRING,
      defaultValue: 'none',
      field: 'subscription_status'
    },
    tokenBalance: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
      field: 'token_balance',
      validate: {
        min: 0
      }
    },
    trialTokensRemaining: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 10000,
      field: 'trial_tokens_remaining',
      validate: {
        min: 0
      }
    },
    // Migration 020: BIGINT comes back from pg as a string; read it as a number.
    balanceUsdMicros: {
      type: DataTypes.BIGINT,
      allowNull: false,
      defaultValue: 0,
      field: 'balance_usd_micros',
      validate: {
        min: 0
      },
      get(this: User): number {
        return Number(this.getDataValue('balanceUsdMicros'));
      }
    },
    currentPeriodStart: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'current_period_start'
    },
    currentPeriodEnd: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'current_period_end'
    },
    cancelAtPeriodEnd: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      field: 'cancel_at_period_end'
    },
    createdAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
      field: 'created_at' // Map to snake_case column name in database
    },
    updatedAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
      field: 'updated_at' // Map to snake_case column name in database
    },
  },
  {
    sequelize,
    modelName: 'User',
    tableName: 'users',
    timestamps: true,
    underscored: true, // This tells Sequelize to use snake_case for all fields
  }
);

export default User;