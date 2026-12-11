'use strict';

const crypto = require('node:crypto');

const ACCOUNT_FIELDS = `id,username,display_name,host,port,minecraft_version,auth_type,enabled,color,role,pearl_keyword,
  created_at,updated_at,last_connected_at,sort_order,reconnect_backoff_ms,is_default`;

function accountFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    host: row.host,
    port: Number(row.port),
    minecraftVersion: row.minecraft_version,
    authType: row.auth_type,
    enabled: Boolean(row.enabled),
    color: row.color,
    role: row.role || 'general',
    pearlKeyword: row.pearl_keyword || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastConnectedAt: row.last_connected_at,
    sortOrder: Number(row.sort_order),
    reconnectBackoffMs: Number(row.reconnect_backoff_ms),
    isDefault: Boolean(row.is_default)
  };
}

class AccountRepository {
  constructor(pool) {
    if (!pool) throw new Error('AccountRepository requires a database pool.');
    this.pool = pool;
  }

  async list({ includeDisabled = true } = {}) {
    const result = await this.pool.query(`SELECT ${ACCOUNT_FIELDS} FROM bot_accounts
      WHERE deleted_at IS NULL${includeDisabled ? '' : ' AND enabled=TRUE'} ORDER BY is_default DESC,sort_order,created_at,id`);
    return result.rows.map(accountFromRow);
  }

  async get(id) {
    const result = await this.pool.query(`SELECT ${ACCOUNT_FIELDS} FROM bot_accounts WHERE id=$1::uuid AND deleted_at IS NULL`, [id]);
    return accountFromRow(result.rows[0]);
  }

  async getDefault() {
    const result = await this.pool.query(`SELECT ${ACCOUNT_FIELDS} FROM bot_accounts
      WHERE deleted_at IS NULL ORDER BY is_default DESC,sort_order,created_at LIMIT 1`);
    return accountFromRow(result.rows[0]);
  }

  async create(input) {
    const id = input.id || crypto.randomUUID();
    const result = await this.pool.query(`INSERT INTO bot_accounts
      (id,username,display_name,host,port,minecraft_version,auth_type,enabled,color,role,sort_order,reconnect_backoff_ms,is_default,pearl_keyword)
      VALUES($1::uuid,$2,$3,$4,$5,$6,$7,$8,$9,$10,
        COALESCE($11,(SELECT COALESCE(MAX(sort_order),-1)+1 FROM bot_accounts)),$12,
        NOT EXISTS(SELECT 1 FROM bot_accounts),$13) RETURNING ${ACCOUNT_FIELDS}`,
    [id,input.username,input.displayName,input.host,input.port,input.minecraftVersion || null,input.authType,
      input.enabled !== false,input.color || null,input.role || 'general',input.sortOrder ?? null,input.reconnectBackoffMs || 5000,
      input.pearlKeyword || null]);
    return accountFromRow(result.rows[0]);
  }

  async update(id, changes) {
    const values = [];
    const assignments = [];
    const columns = {
      username: 'username', displayName: 'display_name', host: 'host', port: 'port',
      minecraftVersion: 'minecraft_version', authType: 'auth_type', enabled: 'enabled', color: 'color', role: 'role', pearlKeyword: 'pearl_keyword',
      sortOrder: 'sort_order', reconnectBackoffMs: 'reconnect_backoff_ms'
    };
    for (const [key, column] of Object.entries(columns)) {
      if (!Object.hasOwn(changes, key)) continue;
      values.push(changes[key]);
      assignments.push(`${column}=$${values.length}`);
    }
    if (!assignments.length) return this.get(id);
    values.push(id);
    const result = await this.pool.query(`UPDATE bot_accounts SET ${assignments.join(',')},updated_at=NOW()
      WHERE id=$${values.length}::uuid RETURNING ${ACCOUNT_FIELDS}`, values);
    return accountFromRow(result.rows[0]);
  }

  async reorder(orderedSecondaryIds) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const locked = await client.query(`SELECT id,is_default FROM bot_accounts
        WHERE deleted_at IS NULL ORDER BY is_default DESC,sort_order,created_at,id FOR UPDATE`);
      const primary = locked.rows.find(row => row.is_default);
      const secondaryIds = locked.rows.filter(row => !row.is_default).map(row => String(row.id));
      const requested = orderedSecondaryIds.map(String);
      if (
        requested.length !== secondaryIds.length ||
        new Set(requested).size !== requested.length ||
        requested.some(id => !secondaryIds.includes(id))
      ) throw new Error('Account order must contain every secondary account exactly once.');

      if (primary) {
        await client.query('UPDATE bot_accounts SET sort_order=0,updated_at=NOW() WHERE id=$1::uuid', [primary.id]);
      }
      for (let index = 0; index < requested.length; index += 1) {
        await client.query('UPDATE bot_accounts SET sort_order=$2,updated_at=NOW() WHERE id=$1::uuid', [requested[index], index + 1]);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    return this.list();
  }

  async remove(id) {
    const result = await this.pool.query(`UPDATE bot_accounts SET enabled=FALSE,deleted_at=NOW(),updated_at=NOW()
      WHERE id=$1::uuid AND is_default=FALSE AND deleted_at IS NULL RETURNING ${ACCOUNT_FIELDS}`, [id]);
    return accountFromRow(result.rows[0]);
  }

  async markConnected(id) {
    await this.pool.query('UPDATE bot_accounts SET last_connected_at=NOW(),updated_at=NOW() WHERE id=$1::uuid', [id]);
  }
}

module.exports = { AccountRepository, accountFromRow };
