import { describe, it, expect, jest, beforeAll } from '@jest/globals';

// A REAL Sequelize instance, but one that never connects: `new Sequelize(...)` only
// builds the dialect + connection-manager config lazily, so Model.init() registers
// rawAttributes and associations without a database. That is exactly what we want to
// assert on here — the mapping, not the round-trip.
jest.mock('../../../../src/config/db', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Sequelize } = require('sequelize');
  return {
    __esModule: true,
    default: new Sequelize('postgres://user:pass@localhost:5432/testdb', { logging: false }),
  };
});

import KnowledgeContext from '../../../../src/db/models/KnowledgeContext';
import Channel from '../../../../src/db/models/Channel';
import Widget from '../../../../src/db/models/Widget';
import User from '../../../../src/db/models/User';
import Folder from '../../../../src/db/models/Folder';
import Video from '../../../../src/db/models/Video';
import ChatSession from '../../../../src/db/models/ChatSession';
import ApiKey from '../../../../src/db/models/ApiKey';
import ContentSource from '../../../../src/db/models/ContentSource';
import WidgetUsp from '../../../../src/db/models/WidgetUsp';
import GuardrailEvent from '../../../../src/db/models/GuardrailEvent';

// Mirror of src/app.ts's association wiring. A model missing from this record never
// gets `associate()` called — which is precisely the bug KC-16 must not ship.
const models: Record<string, any> = {
  User,
  Channel,
  Widget,
  KnowledgeContext,
  Folder,
  Video,
  ChatSession,
  ApiKey,
  ContentSource,
  WidgetUsp,
  GuardrailEvent,
};

// Only the four models KC-16 touches get `associate()` called here — the record above just
// has to be complete enough to satisfy THEIR edges. (src/app.ts associates all of them; doing
// that here would drag in every model's full graph for no added coverage.)
beforeAll(() => {
  [User, Channel, Widget, KnowledgeContext].forEach((model) => {
    (model as any).associate(models);
  });
});

describe('KnowledgeContext model (KC-16)', () => {
  it('maps to the knowledge_contexts table', () => {
    expect(KnowledgeContext.tableName).toBe('knowledge_contexts');
  });

  it('maps every column to its snake_case name', () => {
    const attrs = KnowledgeContext.getAttributes() as Record<string, any>;

    expect(attrs.userId.field).toBe('user_id');
    expect(attrs.contextId.field).toBe('context_id');
    expect(attrs.displayName.field).toBe('display_name');
    expect(attrs.origin.field).toBe('origin');
  });

  it('user_id and context_id are NOT NULL — the pair IS the row (D-01/D-06)', () => {
    const attrs = KnowledgeContext.getAttributes() as Record<string, any>;

    expect(attrs.userId.allowNull).toBe(false);
    expect(attrs.contextId.allowNull).toBe(false);
    expect(attrs.displayName.allowNull).toBe(true);
  });

  it('origin is a plain VARCHAR with a TS union — NOT a Postgres enum (migration 014 uses a CHECK)', () => {
    const attrs = KnowledgeContext.getAttributes() as Record<string, any>;

    // A DataTypes.ENUM here would make Sequelize try to CREATE TYPE on sync and would
    // diverge from the `VARCHAR(20) CHECK (origin IN (...))` column 014 actually created.
    expect(attrs.origin.type.constructor.name).not.toBe('ENUM');
    expect(String(attrs.origin.type)).toMatch(/VARCHAR|STRING/i);
  });

  it('accepts each of the four origins that the CHECK constraint allows', () => {
    const origins = ['channel', 'widget', 'demo', 'document'] as const;
    origins.forEach((origin) => {
      const row = KnowledgeContext.build({ userId: 'u1', contextId: 'ctx', origin });
      expect(row.origin).toBe(origin);
    });
  });

  it('belongsTo User and hasMany Channel/Widget', () => {
    expect(KnowledgeContext.associations.user).toBeDefined();
    expect(KnowledgeContext.associations.channels).toBeDefined();
    expect(KnowledgeContext.associations.widgets).toBeDefined();
  });
});

describe('Channel / Widget knowledge_context_id FK (KC-16)', () => {
  it('Channel exposes knowledgeContextId mapped to knowledge_context_id', () => {
    const attrs = Channel.getAttributes() as Record<string, any>;

    expect(attrs.knowledgeContextId).toBeDefined();
    expect(attrs.knowledgeContextId.field).toBe('knowledge_context_id');
    // Nullable during rollout: the resolver keeps a fallback chain (KC-17).
    expect(attrs.knowledgeContextId.allowNull).toBe(true);
  });

  it('Widget exposes knowledgeContextId mapped to knowledge_context_id', () => {
    const attrs = Widget.getAttributes() as Record<string, any>;

    expect(attrs.knowledgeContextId).toBeDefined();
    expect(attrs.knowledgeContextId.field).toBe('knowledge_context_id');
    expect(attrs.knowledgeContextId.allowNull).toBe(true);
  });

  it('Channel and Widget each belongTo a knowledgeContext', () => {
    expect(Channel.associations.knowledgeContext).toBeDefined();
    expect(Widget.associations.knowledgeContext).toBeDefined();
  });

  it('KC-18 retains widget.channelId — it is still the NAME-AUTHORITY key, only demoted from resolution', () => {
    const attrs = Widget.getAttributes() as Record<string, any>;
    expect(attrs.channelId).toBeDefined();
    expect(attrs.channelId.field).toBe('channel_id');
  });
});

describe('User associations (KC-16)', () => {
  it('User hasMany Widget — this association did not exist before KC-16', () => {
    expect(User.associations.widgets).toBeDefined();
  });

  it('User hasMany KnowledgeContext', () => {
    expect(User.associations.knowledgeContexts).toBeDefined();
  });
});
