const { randomUUID } = require('crypto')

const TABLE = 'lti13_records'
const ID_TOKEN_RETENTION_HOURS = 24
const ID_TOKEN_CLEANUP_INTERVAL_MS = 60 * 60 * 1000

const platformFields = new Set([
	'url',
	'clientId',
	'name',
	'authenticationEndpoint',
	'accessTokenEndpoint',
	'authorizationServer',
	'idTokenValidation',
	'active',
	'keys'
])

const recordKey = (...parts) => JSON.stringify(parts)
const notUndefined = value => typeof value !== 'undefined'

class PostgresDatabaseManager {
	constructor(database, loggerInstance) {
		this.db = database || require('./db')
		this.logger = loggerInstance || require('./logger')
		this.isReady = false
		this.readyPromise = null
		this.cleanupTimer = null
	}

	async listen() {
		if (this.isReady) return
		if (this.readyPromise) return this.readyPromise

		this.readyPromise = (async () => {
			// Verify the shared Obojobo PostgreSQL connection and ensure old ID tokens are pruned.
			await this.db.one('SELECT 1')
			await this.cleanupExpiredIdTokens()
			this.cleanupTimer = setInterval(() => {
				this.cleanupExpiredIdTokens().catch(error => {
					this.logger.error('LTI 1.3 ID-token cleanup failed', error)
				})
			}, ID_TOKEN_CLEANUP_INTERVAL_MS)
			if (typeof this.cleanupTimer.unref === 'function') this.cleanupTimer.unref()
			this.isReady = true
		})()

		try {
			await this.readyPromise
		} catch (error) {
			this.readyPromise = null
			throw error
		}
	}

	async close() {
		if (this.cleanupTimer) clearInterval(this.cleanupTimer)
		this.cleanupTimer = null
		this.isReady = false
		this.readyPromise = null
		// Do not close this.db: it is Obojobo's shared pg-promise connection.
	}

	async getPlatforms(filter = {}) {
		this.ensureReady()

		const conditions = ["record_type = 'platform'"]
		const values = {}
		if (notUndefined(filter.url)) {
			conditions.push("data->>'url' = $[url]")
			values.url = filter.url
		}
		if (notUndefined(filter.name)) {
			conditions.push("data->>'name' = $[name]")
			values.name = filter.name
		}
		if (notUndefined(filter.clientId)) {
			if (Array.isArray(filter.clientId)) {
				if (filter.clientId.length === 0) return []
				const clientIdParams = filter.clientId.map((clientId, index) => {
					const paramName = `clientId${index}`
					values[paramName] = clientId
					return `$[${paramName}]`
				})
				conditions.push(`data->>'clientId' IN (${clientIdParams.join(', ')})`)
			} else {
				conditions.push("data->>'clientId' = $[clientId]")
				values.clientId = filter.clientId
			}
		}

		const rows = await this.db.manyOrNone(
			`SELECT id::text AS id, data FROM ${TABLE} WHERE ${conditions.join(' AND ')}`,
			values
		)
		return rows.map(row => this.toPlatformRecord(row))
	}

	async getPlatformById(id) {
		this.ensureReady()
		const row = await this.db.oneOrNone(
			`SELECT id::text AS id, data FROM ${TABLE} WHERE record_type = 'platform' AND id::text = $[id]`,
			{ id }
		)
		return row ? this.toPlatformRecord(row) : void 0
	}

	async getPlatformByUrlAndClientId(url, clientId) {
		this.ensureReady()
		const row = await this.db.oneOrNone(
			`SELECT id::text AS id, data FROM ${TABLE} WHERE record_type = 'platform' AND record_key = $[recordKey]`,
			{ recordKey: recordKey(url, clientId) }
		)
		return row ? this.toPlatformRecord(row) : void 0
	}

	async savePlatform(platform) {
		this.ensureReady()
		const row = await this.db.one(
			`INSERT INTO ${TABLE} (record_type, record_key, data)
			VALUES ('platform', $[recordKey], $[data]::jsonb)
			ON CONFLICT (record_type, record_key) DO UPDATE SET data = EXCLUDED.data
			RETURNING id::text AS id`,
			{
				recordKey: recordKey(platform.url, platform.clientId),
				data: JSON.stringify(platform)
			}
		)
		return row.id
	}

	async updatePlatformById(id, fields) {
		this.ensureReady()
		const patch = Object.fromEntries(
			Object.entries(fields).filter(([field]) => platformFields.has(field))
		)
		if (Object.keys(patch).length === 0) return

		return this.db.tx(async transaction => {
			const row = await transaction.oneOrNone(
				`SELECT record_key, data FROM ${TABLE}
				WHERE record_type = 'platform' AND id::text = $[id] FOR UPDATE`,
				{ id }
			)
			if (!row) return

			const data = { ...row.data }
			Object.entries(patch).forEach(([field, value]) => {
				if (!notUndefined(value)) delete data[field]
				else data[field] = value
			})
			const nextRecordKey = recordKey(data.url, data.clientId)
			await transaction.none(
				`UPDATE ${TABLE} SET record_key = $[recordKey], data = $[data]::jsonb
				WHERE record_type = 'platform' AND id::text = $[id]`,
				{ id, recordKey: nextRecordKey, data: JSON.stringify(data) }
			)
		})
	}

	async deletePlatformById(id) {
		this.ensureReady()
		await this.db.none(`DELETE FROM ${TABLE} WHERE record_type = 'platform' AND id::text = $[id]`, {
			id
		})
	}

	async getAccessToken(platformUrl, clientId, scopes) {
		this.ensureReady()
		const row = await this.db.oneOrNone(
			`SELECT data FROM ${TABLE} WHERE record_type = 'access_token' AND record_key = $[recordKey]`,
			{ recordKey: recordKey(platformUrl, clientId, scopes) }
		)
		return row ? row.data : void 0
	}

	async saveAccessToken(platformUrl, clientId, scopes, token) {
		this.ensureReady()
		const row = await this.db.one(
			`INSERT INTO ${TABLE} (record_type, record_key, data)
			VALUES ('access_token', $[recordKey], $[data]::jsonb)
			ON CONFLICT (record_type, record_key)
			DO UPDATE SET data = EXCLUDED.data, created_at = NOW()
			RETURNING id::text AS id`,
			{
				recordKey: recordKey(platformUrl, clientId, scopes),
				data: JSON.stringify(token)
			}
		)
		return row.id
	}

	async getIdToken(id) {
		this.ensureReady()
		const row = await this.db.oneOrNone(
			`SELECT record_key, data FROM ${TABLE} WHERE record_type = 'id_token' AND record_key = $[id]`,
			{ id }
		)
		return row ? { ...row.data, id: row.record_key } : void 0
	}

	async saveIdToken(token) {
		this.ensureReady()
		const id = randomUUID()
		await this.db.none(
			`INSERT INTO ${TABLE} (record_type, record_key, data)
			VALUES ('id_token', $[id], $[data]::jsonb)`,
			{ id, data: JSON.stringify(token) }
		)
		return id
	}

	async saveNonce(nonce) {
		this.ensureReady()
		const row = await this.db.one(
			`INSERT INTO ${TABLE} (record_type, record_key, data)
			VALUES ('nonce', $[nonce], $[data]::jsonb)
			RETURNING id::text AS id`,
			{ nonce, data: JSON.stringify({ nonce }) }
		)
		return row.id
	}

	async consumeNonce(nonce) {
		this.ensureReady()
		const row = await this.db.oneOrNone(
			`DELETE FROM ${TABLE} WHERE record_type = 'nonce' AND record_key = $[nonce] RETURNING id`,
			{ nonce }
		)
		return Boolean(row)
	}

	async cleanupExpiredIdTokens() {
		await this.db.none(
			`DELETE FROM ${TABLE}
			WHERE (record_type = 'id_token' AND created_at < NOW() - INTERVAL '${ID_TOKEN_RETENTION_HOURS} hours')
			OR (record_type = 'access_token' AND created_at < NOW() - INTERVAL '1 hour')
			OR (record_type = 'nonce' AND created_at < NOW() - INTERVAL '10 minutes')`
		)
	}

	ensureReady() {
		if (!this.isReady) throw new Error('LTI 1.3 Postgres database manager has not been initialized')
	}

	toPlatformRecord(row) {
		return { ...row.data, id: row.id }
	}
}

module.exports = PostgresDatabaseManager
