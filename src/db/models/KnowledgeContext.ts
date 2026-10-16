import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';

/**
 * KnowledgeContext (KC-16 / D-06 — decision record: docs/adr/ADR-0001-knowledge-context-entity.md)
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THIS ROW *IS* THE `(userId, contextId)` PAIR — the D-01 unit that crosses the wire
 * to chat-copilot. One row = one knowledge namespace = one Qdrant collection family
 * (`cc-{userId}-{contextId}-default` / `-memory`) = one kernel persona key. UNIQUE is on
 * the PAIR, never on `context_id` alone: two different users each owning a folder slugged
 * 'claude' is real production data.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * 🔴 IT IS A REGISTRY, NOT THE PHYSICAL-LOCATION AUTHORITY.
 * The row records what a context is CALLED. It does not know where the vectors physically
 * ARE. For an ADOPTED DEMO WIDGET the two deliberately disagree: `adoptDemoContent` re-keys
 * the widget (and, since KC-17, this FK) to the adopting user, while the widget's stored
 * `qdrant_collection_name` keeps pointing at `cc-{DEMO_ACCOUNT_ID}-{widget.id}-default`,
 * where the vectors actually live. At READ time the STORED name still wins
 * (`collectionNameForWidget`). The registry moves; the data does not (D-07).
 *
 * 🔴 `origin` IS PROVENANCE FOR HUMANS AND THE KC-19 CHECKER — IT IS NOT A ROUTING INPUT.
 * `origin` is a property of this SHARED ROW; channel-boundness is a property of the ENTITY.
 * They are not the same partition: a STANDALONE widget whose slug collides with one of the
 * same user's channel `context_id`s legitimately attaches to that channel's `origin='channel'`
 * row (migration 014 backfills exactly this). If name authority were keyed on `origin`, that
 * widget would take the channel branch, lose its stored collection name, and its vectors would
 * be orphaned. The name-authority partition is keyed on `widget.channelId`.
 *
 * See the header of src/services/context/knowledgeContextResolver.ts for the full rule.
 */

export type KnowledgeContextOrigin = 'channel' | 'widget' | 'demo' | 'document' | 'collection';

export interface KnowledgeContextAttributes {
  id: string;
  userId: string;
  /** The RAW context identifier — folder slug, channel id, or widget slug/id. NEVER normalized. */
  contextId: string;
  /** Human label for UI surfaces (KC-4). Cosmetic only — never an input to routing or naming. */
  displayName: string | null;
  /** PROVENANCE ONLY. See the header. Never branch routing on this. */
  origin: KnowledgeContextOrigin;
  createdAt: Date;
  updatedAt: Date;
}

interface KnowledgeContextCreationAttributes
  extends Optional<
    KnowledgeContextAttributes,
    'id' | 'createdAt' | 'updatedAt' | 'displayName' | 'origin'
  > {}

class KnowledgeContext
  extends Model<KnowledgeContextAttributes, KnowledgeContextCreationAttributes>
  implements KnowledgeContextAttributes
{
  public id!: string;
  public userId!: string;
  public contextId!: string;
  public displayName!: string | null;
  public origin!: KnowledgeContextOrigin;
  public createdAt!: Date;
  public updatedAt!: Date;

  static associate(models: any) {
    KnowledgeContext.belongsTo(models.User, {
      foreignKey: 'userId',
      as: 'user'
    });
    KnowledgeContext.hasMany(models.Channel, {
      foreignKey: 'knowledgeContextId',
      as: 'channels'
    });
    KnowledgeContext.hasMany(models.Widget, {
      foreignKey: 'knowledgeContextId',
      as: 'widgets'
    });
  }
}

KnowledgeContext.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: {
        model: 'users',
        key: 'id'
      },
      field: 'user_id'
    },
    contextId: {
      type: DataTypes.STRING(255),
      allowNull: false,
      field: 'context_id'
    },
    displayName: {
      type: DataTypes.STRING(255),
      allowNull: true,
      field: 'display_name'
    },
    // VARCHAR(20) + a CHECK constraint in migration 014 — NOT a Postgres enum type.
    // DataTypes.ENUM here would make Sequelize emit a CREATE TYPE on sync and diverge
    // from the column that actually exists. The union is enforced in TypeScript.
    origin: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: 'channel',
      field: 'origin'
    },
    createdAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
      field: 'created_at'
    },
    updatedAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
      field: 'updated_at'
    },
  },
  {
    sequelize,
    modelName: 'KnowledgeContext',
    tableName: 'knowledge_contexts',
    timestamps: true,
    underscored: true,
  }
);

export default KnowledgeContext;
