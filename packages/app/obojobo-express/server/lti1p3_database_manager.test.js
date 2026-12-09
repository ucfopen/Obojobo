jest.mock('./db')
jest.mock('./logger')

const PostgresDatabaseManager = require('./lti1p3_database_manager')
const defaultDatabase = require('./db')
const defaultLogger = require('./logger')

describe('LTI 1.3 Postgres database manager', () => {
	let database
	let logger
	let manager

	beforeEach(() => {
		database = {
			one: jest.fn().mockResolvedValue({ id: 'record-id' }),
			oneOrNone: jest.fn().mockResolvedValue(null),
			manyOrNone: jest.fn().mockResolvedValue([]),
			none: jest.fn().mockResolvedValue(),
			tx: jest.fn()
		}
		logger = { error: jest.fn() }
		manager = new PostgresDatabaseManager(database, logger)
	})

	afterEach(async () => {
		await manager.close()
	})

	const initializeManager = async () => manager.listen()

	test('uses the application database and logger when dependencies are not injected', () => {
		const defaultManager = new PostgresDatabaseManager()

		expect(defaultManager.db).toBe(defaultDatabase)
		expect(defaultManager.logger).toBe(defaultLogger)
	})

	test('connects through the shared application database and prunes expired id tokens', async () => {
		await initializeManager()
		await initializeManager()

		expect(database.one).toHaveBeenCalledTimes(1)
		expect(database.one).toHaveBeenCalledWith('SELECT 1')
		expect(database.none).toHaveBeenCalledWith(expect.stringContaining("record_type = 'id_token'"))
	})

	test('shares an in-flight initialization and can retry after initialization fails', async () => {
		let finishConnectionCheck
		database.one.mockReturnValueOnce(
			new Promise(resolve => {
				finishConnectionCheck = resolve
			})
		)

		const firstListen = manager.listen()
		const secondListen = manager.listen()
		expect(database.one).toHaveBeenCalledTimes(1)
		finishConnectionCheck({})
		await Promise.all([firstListen, secondListen])
		expect(manager.isReady).toBe(true)

		await manager.close()
		manager = new PostgresDatabaseManager(database, logger)
		const initializationError = new Error('database unavailable')
		database.one.mockRejectedValueOnce(initializationError)

		await expect(manager.listen()).rejects.toBe(initializationError)
		expect(manager.isReady).toBe(false)
		expect(manager.readyPromise).toBe(null)

		database.one.mockResolvedValueOnce({})
		await manager.listen()
		expect(manager.isReady).toBe(true)
	})

	test('logs failures from the periodic expired-record cleanup', async () => {
		let cleanupCallback
		const cleanupTimer = { unref: jest.fn() }
		const setIntervalSpy = jest.spyOn(global, 'setInterval').mockImplementation(callback => {
			cleanupCallback = callback
			return cleanupTimer
		})
		const clearIntervalSpy = jest.spyOn(global, 'clearInterval').mockImplementation(() => {})
		const cleanupError = new Error('cleanup failed')

		try {
			await initializeManager()
			expect(cleanupTimer.unref).toHaveBeenCalled()

			database.none.mockRejectedValueOnce(cleanupError)
			cleanupCallback()
			await new Promise(resolve => setImmediate(resolve))

			expect(database.none).toHaveBeenCalledTimes(2)
			expect(logger.error).toHaveBeenCalledWith('LTI 1.3 ID-token cleanup failed', cleanupError)
			await manager.close()
			expect(clearIntervalSpy).toHaveBeenCalledWith(cleanupTimer)
		} finally {
			setIntervalSpy.mockRestore()
			clearIntervalSpy.mockRestore()
		}
	})

	test('filters platform lookups and returns platform records with string ids', async () => {
		await initializeManager()
		database.manyOrNone.mockResolvedValueOnce([
			{ id: 'platform-id', data: { url: 'https://lms.example', clientId: 'client-id' } }
		])

		const platforms = await manager.getPlatforms({
			url: 'https://lms.example',
			clientId: ['client-id', 'other-client']
		})

		expect(database.manyOrNone).toHaveBeenCalledWith(
			expect.stringContaining("data->>'url' = $[url]"),
			{
				url: 'https://lms.example',
				clientId0: 'client-id',
				clientId1: 'other-client'
			}
		)
		expect(platforms).toEqual([
			{ id: 'platform-id', url: 'https://lms.example', clientId: 'client-id' }
		])
	})

	test('does not query for an empty client ID filter', async () => {
		await initializeManager()

		await expect(manager.getPlatforms({ clientId: [] })).resolves.toEqual([])
		expect(database.manyOrNone).not.toHaveBeenCalled()
	})

	test('supports name and scalar client ID filters and returns no-filter queries', async () => {
		await initializeManager()
		database.manyOrNone.mockResolvedValueOnce([]).mockResolvedValueOnce([])

		await expect(manager.getPlatforms({ name: 'Canvas', clientId: 'client-id' })).resolves.toEqual(
			[]
		)
		expect(database.manyOrNone).toHaveBeenLastCalledWith(
			expect.stringContaining("data->>'clientId' = $[clientId]"),
			{ name: 'Canvas', clientId: 'client-id' }
		)

		await expect(manager.getPlatforms()).resolves.toEqual([])
		expect(database.manyOrNone).toHaveBeenLastCalledWith(
			expect.stringContaining("WHERE record_type = 'platform'"),
			{}
		)
	})

	test('returns platform records by ID or issuer/client ID and handles missing rows', async () => {
		await initializeManager()
		database.oneOrNone
			.mockResolvedValueOnce({
				id: 'platform-id',
				data: { url: 'https://lms.example', clientId: 'client-id' }
			})
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce({
				id: 'platform-id',
				data: { url: 'https://lms.example', clientId: 'client-id' }
			})
			.mockResolvedValueOnce(null)

		await expect(manager.getPlatformById('platform-id')).resolves.toEqual({
			id: 'platform-id',
			url: 'https://lms.example',
			clientId: 'client-id'
		})
		await expect(manager.getPlatformById('missing-platform')).resolves.toBeUndefined()
		await expect(
			manager.getPlatformByUrlAndClientId('https://lms.example', 'client-id')
		).resolves.toEqual({
			id: 'platform-id',
			url: 'https://lms.example',
			clientId: 'client-id'
		})
		await expect(
			manager.getPlatformByUrlAndClientId('https://missing.example', 'client-id')
		).resolves.toBeUndefined()
	})

	test('upserts platforms by issuer and client ID', async () => {
		await initializeManager()
		const platform = { url: 'https://lms.example', clientId: 'client-id', active: true }

		await expect(manager.savePlatform(platform)).resolves.toBe('record-id')
		expect(database.one).toHaveBeenLastCalledWith(
			expect.stringContaining("VALUES ('platform', $[recordKey], $[data]::jsonb)"),
			{
				recordKey: JSON.stringify([platform.url, platform.clientId]),
				data: JSON.stringify(platform)
			}
		)
	})

	test('updates a platform record and its lookup key transactionally', async () => {
		await initializeManager()
		const transaction = {
			oneOrNone: jest.fn().mockResolvedValue({
				record_key: JSON.stringify(['https://old.example', 'client-id']),
				data: { url: 'https://old.example', clientId: 'client-id', active: false }
			}),
			none: jest.fn().mockResolvedValue()
		}
		database.tx.mockImplementation(callback => callback(transaction))

		await manager.updatePlatformById('platform-id', {
			url: 'https://new.example',
			active: true,
			unsafeField: 'ignored'
		})

		expect(transaction.none).toHaveBeenCalledWith(
			expect.stringContaining('SET record_key = $[recordKey], data = $[data]::jsonb'),
			expect.objectContaining({
				id: 'platform-id',
				recordKey: JSON.stringify(['https://new.example', 'client-id']),
				data: JSON.stringify({ url: 'https://new.example', clientId: 'client-id', active: true })
			})
		)
	})

	test('skips empty platform updates and missing platform rows', async () => {
		await initializeManager()
		const transaction = {
			oneOrNone: jest.fn().mockResolvedValue(null),
			none: jest.fn()
		}
		database.tx.mockImplementation(callback => callback(transaction))

		await manager.updatePlatformById('platform-id', { unsupportedField: true })
		expect(database.tx).not.toHaveBeenCalled()

		await manager.updatePlatformById('missing-platform', { active: true })
		expect(transaction.oneOrNone).toHaveBeenCalledTimes(1)
		expect(transaction.none).not.toHaveBeenCalled()
	})

	test('removes explicitly undefined platform fields during an update', async () => {
		await initializeManager()
		const transaction = {
			oneOrNone: jest.fn().mockResolvedValue({
				record_key: JSON.stringify(['https://lms.example', 'client-id']),
				data: { url: 'https://lms.example', clientId: 'client-id', active: true }
			}),
			none: jest.fn().mockResolvedValue()
		}
		database.tx.mockImplementation(callback => callback(transaction))

		await manager.updatePlatformById('platform-id', { active: undefined })

		expect(transaction.none).toHaveBeenCalledWith(
			expect.any(String),
			expect.objectContaining({
				recordKey: JSON.stringify(['https://lms.example', 'client-id']),
				data: JSON.stringify({ url: 'https://lms.example', clientId: 'client-id' })
			})
		)
	})

	test('deletes a platform record by ID', async () => {
		await initializeManager()

		await manager.deletePlatformById('platform-id')

		expect(database.none).toHaveBeenCalledWith(
			expect.stringContaining("DELETE FROM lti13_records WHERE record_type = 'platform'"),
			{ id: 'platform-id' }
		)
	})

	test('stores access tokens and id tokens with retrievable values', async () => {
		await initializeManager()
		const accessToken = {
			access_token: 'token',
			token_type: 'Bearer',
			expires_in: 3600,
			createdAt: 100
		}
		database.oneOrNone.mockResolvedValueOnce({ data: accessToken })
		database.one.mockResolvedValueOnce({ id: 'access-token-id' })
		database.oneOrNone.mockResolvedValueOnce({
			record_key: 'id-token-id',
			data: { sub: 'learner' }
		})

		await expect(manager.getAccessToken('issuer', 'client', 'scope')).resolves.toEqual(accessToken)
		await expect(manager.saveAccessToken('issuer', 'client', 'scope', accessToken)).resolves.toBe(
			'access-token-id'
		)
		await expect(manager.getIdToken('id-token-id')).resolves.toEqual({
			sub: 'learner',
			id: 'id-token-id'
		})
	})

	test('returns undefined when access-token or ID-token records are missing', async () => {
		await initializeManager()

		await expect(manager.getAccessToken('issuer', 'client', 'scope')).resolves.toBeUndefined()
		await expect(manager.getIdToken('missing-id-token')).resolves.toBeUndefined()
	})

	test('stores ID tokens and nonces', async () => {
		await initializeManager()
		const idToken = { sub: 'learner', iss: 'https://lms.example' }

		const id = await manager.saveIdToken(idToken)
		await manager.saveNonce('nonce-value')

		expect(id).toMatch(/^[0-9a-f-]{36}$/i)
		expect(database.none).toHaveBeenCalledWith(
			expect.stringContaining("VALUES ('id_token', $[id], $[data]::jsonb)"),
			{ id, data: JSON.stringify(idToken) }
		)
		expect(database.one).toHaveBeenLastCalledWith(
			expect.stringContaining("VALUES ('nonce', $[nonce], $[data]::jsonb)"),
			{ nonce: 'nonce-value', data: JSON.stringify({ nonce: 'nonce-value' }) }
		)
	})

	test('consumes a nonce only once', async () => {
		await initializeManager()
		database.oneOrNone.mockResolvedValueOnce({ id: 'nonce-id' }).mockResolvedValueOnce(null)

		await expect(manager.consumeNonce('nonce')).resolves.toBe(true)
		await expect(manager.consumeNonce('nonce')).resolves.toBe(false)
	})

	test('requires initialization before data access', async () => {
		await expect(manager.getPlatforms()).rejects.toThrow(
			'LTI 1.3 Postgres database manager has not been initialized'
		)
	})
})
