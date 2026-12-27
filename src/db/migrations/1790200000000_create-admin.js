export const shorthands = undefined;

/**
 * The private admin dashboard: its own accounts and sign-ins, entirely
 * separate from `users`, plus a history of what was done to whom.
 */
export const up = (pgm) => {
  // On the owner, not the company, so people who signed up but never created
  // a company are covered too. 'active' | 'suspended' | 'banned', checked at
  // the app layer.
  pgm.addColumn('users', { access_status: { type: 'text', notNull: true, default: 'active' } });

  pgm.createTable('admins', {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
    email: { type: 'citext', notNull: true, unique: true },
    password_hash: { type: 'text', notNull: true },
    totp_secret: { type: 'text', notNull: true }, // encrypted with ADMIN_SECRET_KEY
    last_totp_step: { type: 'bigint' }, // so one authenticator code works once
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  });

  pgm.createTable('admin_backup_codes', {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
    admin_id: { type: 'uuid', notNull: true, references: 'admins' },
    code_hash: { type: 'text', notNull: true },
    used_at: { type: 'timestamptz' },
  });
  pgm.createIndex('admin_backup_codes', 'admin_id');

  pgm.createTable('admin_sessions', {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
    admin_id: { type: 'uuid', notNull: true, references: 'admins' },
    token_hash: { type: 'text', notNull: true, unique: true },
    last_active_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    revoked_at: { type: 'timestamptz' },
  });

  // Written once, never updated or deleted by the app.
  pgm.createTable('admin_actions', {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
    admin_id: { type: 'uuid', notNull: true, references: 'admins' },
    user_id: { type: 'uuid', notNull: true, references: 'users' },
    from_status: { type: 'text', notNull: true },
    to_status: { type: 'text', notNull: true },
    reason: { type: 'text', notNull: true },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  });
  pgm.createIndex('admin_actions', 'user_id');

  // "When was this shop's last sale?" is asked for every client on the list.
  pgm.createIndex('orders', ['shop_id', 'created_at']);
};

export const down = (pgm) => {
  pgm.dropIndex('orders', ['shop_id', 'created_at']);
  pgm.dropTable('admin_actions');
  pgm.dropTable('admin_sessions');
  pgm.dropTable('admin_backup_codes');
  pgm.dropTable('admins');
  pgm.dropColumn('users', 'access_status');
};
