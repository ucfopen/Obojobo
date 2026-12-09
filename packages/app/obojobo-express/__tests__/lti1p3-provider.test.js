let mockProvider
let mockProviderOptions
let mockUser

jest.mock('ltijs', () => ({
	Provider: jest.fn().mockImplementation(options => {
		mockProviderOptions = options
		return mockProvider
	})
}))
jest.mock('../server/config', () => ({
	lti: {
		oboBasePublicUrl: 'https://obo.example.test:8443',
		usernameParam: 'platform.lis.person_sourcedid'
	}
}))
jest.mock('../server/db', () => ({ one: jest.fn() }))
jest.mock('../server/insert_event', () => jest.fn())
jest.mock('../server/logger', () => ({ info: jest.fn(), error: jest.fn() }))
jest.mock('../server/obo_events', () => ({ emit: jest.fn() }))
jest.mock('../server/lti1p3_database_manager', () => jest.fn())
jest.mock('../server/models/user', () => {
	const User = jest.fn().mockImplementation(() => mockUser)
	User.clearSessionsForUserById = jest.fn()
	return User
})
jest.mock('../server/models/visit', () => ({
	EVENT_BEFORE_NEW_VISIT: 'before_new_visit',
	createVisit: jest.fn()
}))
jest.mock('../server/express_validators', () => ({
	requireCanViewEditor: (req, res, next) => next()
}))
jest.mock('obojobo-module-selector/server/lti1p3/module-selector', () => jest.fn())

const createLti13Provider = require('../server/lti1p3_provider')
const config = require('../server/config')
const db = require('../server/db')
const insertEvent = require('../server/insert_event')
const logger = require('../server/logger')
const oboEvents = require('../server/obo_events')
const User = require('../server/models/user')
const Visit = require('../server/models/visit')
const showModuleSelector = require('obojobo-module-selector/server/lti1p3/module-selector')

const makeExpressApp = () => {
	const routes = []
	const app = {
		routes,
		use: jest.fn(),
		get(path, handler) {
			routes.push({ method: 'GET', path, handler })
		},
		post(path, handler) {
			routes.push({ method: 'POST', path, handler })
		},
		route(path) {
			const route = { method: 'ROUTE', path, handlers: [] }
			const builder = {
				post(...handlers) {
					route.handlers.push(...handlers.flat())
					return builder
				}
			}
			routes.push(route)
			return builder
		}
	}

	return app
}

const makeContext = (target, resourceLinkId = 'resource-link-id') => ({
	ltik: 'signed-launch-context',
	rawIdToken: { iss: 'https://canvas.example', sub: 'platform-user-id' },
	idToken: {
		user: {
			id: 'platform-user-id',
			email: 'learner@example.test',
			givenName: 'Learner',
			familyName: 'Example',
			roles: []
		},
		platform: {
			clientId: 'canvas-client-id',
			lis: { person_sourcedid: 'sourced-user-id' }
		},
		launch: { target, resource: { id: resourceLinkId } },
		services: { assignmentAndGrades: { lineItemId: null } }
	}
})

const makeRequest = overrides => ({
	body: {},
	query: {},
	params: {},
	headers: {},
	connection: { remoteAddress: '127.0.0.1' },
	currentUser: null,
	responseHandled: false,
	session: { save: callback => callback(null) },
	setCurrentUser(user) {
		this.currentUser = user
	},
	requireCurrentDocument: jest.fn().mockResolvedValue({
		draftId: 'draft-id',
		contentId: 'content-id',
		score_importable: true
	}),
	...overrides
})

const makeResponse = overrides => ({
	headersSent: false,
	status: jest.fn(function() {
		return this
	}),
	json: jest.fn(),
	type: jest.fn(function() {
		return this
	}),
	send: jest.fn(function() {
		return this
	}),
	redirect: jest.fn(),
	set: jest.fn(function() {
		return this
	}),
	...overrides
})

const findRoute = (expressApp, method, path) =>
	expressApp.routes.find(route => route.method === method && route.path === path)

describe('LTI 1.3 provider launch routes', () => {
	beforeEach(() => {
		jest.clearAllMocks()
		db.one.mockReset().mockResolvedValue({ id: 'launch-id' })
		insertEvent.mockReset().mockResolvedValue(true)
		Visit.createVisit
			.mockReset()
			.mockResolvedValue({ visitId: 'visit-id', deactivatedVisitIds: [] })
		User.clearSessionsForUserById.mockReset().mockResolvedValue()
		showModuleSelector.mockReset()
		mockUser = {
			id: 'user-id',
			saveOrCreate: jest.fn().mockResolvedValue(),
			hasPermission: jest.fn().mockReturnValue(true)
		}
		mockProvider = {
			launchService: { registerLaunchRoute: jest.fn() },
			dynamicRegistrationService: {
				register: jest.fn().mockResolvedValue('registration complete')
			},
			getLaunchContext: jest.fn(),
			listen: jest.fn().mockResolvedValue(),
			onDynamicRegistration: jest.fn(),
			onResourceLink: jest.fn(),
			onDeepLinking: jest.fn()
		}
		mockProviderOptions = null
	})

	test('registers existing Canvas launch URLs as additional Ltijs launch routes', () => {
		const expressRoute = { post: jest.fn() }
		expressRoute.post.mockReturnValue(expressRoute)
		const expressApp = {
			use: jest.fn(),
			route: jest.fn(() => expressRoute)
		}

		createLti13Provider(expressApp)

		expect(createLti13Provider.getProvider()).toBe(mockProvider)
		expect(mockProviderOptions.routes.launchRoute).toBe('/ltilaunch/')
		expect(mockProvider.launchService.registerLaunchRoute).toHaveBeenNthCalledWith(
			1,
			'/lti/canvas/course_navigation'
		)
		expect(mockProvider.launchService.registerLaunchRoute).toHaveBeenNthCalledWith(
			2,
			'/lti/canvas/resource_selection'
		)
		expect(mockProvider.onResourceLink).toHaveBeenCalledTimes(1)
		expect(mockProvider.onDeepLinking).toHaveBeenCalledTimes(1)
	})

	test('sets the Canvas tool domain from the public hostname', async () => {
		const expressRoute = { post: jest.fn() }
		expressRoute.post.mockReturnValue(expressRoute)
		const expressApp = {
			use: jest.fn(),
			route: jest.fn(() => expressRoute)
		}

		createLti13Provider(expressApp)

		const onDynamicRegistration = mockProvider.onDynamicRegistration.mock.calls[0][0]
		const response = { html: jest.fn() }
		await onDynamicRegistration(
			{
				query: { openid_configuration: 'https://canvas.example/oidc', registration_token: 'token' }
			},
			response
		)

		const overrides = mockProvider.dynamicRegistrationService.register.mock.calls[0][2]
		expect(overrides['https://purl.imsglobal.org/spec/lti-tool-configuration'].domain).toBe(
			'obo.example.test'
		)
		expect(mockProviderOptions.dynamicRegistration).not.toHaveProperty('domain')
		expect(response.html).toHaveBeenCalledWith('registration complete')
	})

	test('registers guarded HTTP routes and rewrites a view target at login', async () => {
		const expressApp = makeExpressApp()
		const providerServer = createLti13Provider(expressApp)
		const originalTarget = 'https://obo.example.test:8443/view/draft-id/page?score_import=true'
		const launchHandler = jest.fn(async (request, response) => response.html('login response'))
		mockProviderOptions.httpHandler.registerRoute('/lti/login', ['GET', 'POST'], launchHandler)
		await mockProviderOptions.httpHandler.listen()
		await mockProviderOptions.httpHandler.close()
		const loginRoute = findRoute(expressApp, 'GET', '/lti/login')

		const unreadyResponse = makeResponse()
		await loginRoute.handler(makeRequest(), unreadyResponse, jest.fn())
		expect(unreadyResponse.status).toHaveBeenCalledWith(503)
		expect(unreadyResponse.json).toHaveBeenCalledWith({ error: 'LTI provider is not initialized' })
		expect(launchHandler).not.toHaveBeenCalled()

		await providerServer.start()
		const request = makeRequest({ query: { target_link_uri: originalTarget }, body: null })
		const response = makeResponse()
		await loginRoute.handler(request, response, jest.fn())

		const rewrittenTarget = new URL(request.body.target_link_uri)
		expect(rewrittenTarget.pathname).toBe('/ltilaunch/')
		expect(rewrittenTarget.searchParams.get('obo_target')).toBe(originalTarget)
		expect(request.query.target_link_uri).toBe(request.body.target_link_uri)
		expect(launchHandler).toHaveBeenCalledWith(request, response)
		expect(response.type).toHaveBeenCalledWith('html')
		expect(response.send).toHaveBeenCalledWith('login response')
		expect(expressApp.routes.filter(route => route.path === '/lti/login')).toHaveLength(2)

		const bodyTargetRequest = makeRequest({
			query: {},
			body: { target_link_uri: originalTarget }
		})
		await loginRoute.handler(bodyTargetRequest, makeResponse({ html: jest.fn() }), jest.fn())
		expect(new URL(bodyTargetRequest.query.target_link_uri).searchParams.get('obo_target')).toBe(
			originalTarget
		)

		const nonObjectBodyRequest = makeRequest({
			query: { target_link_uri: originalTarget },
			body: 'form data'
		})
		await loginRoute.handler(nonObjectBodyRequest, makeResponse({ html: jest.fn() }), jest.fn())
		expect(new URL(nonObjectBodyRequest.query.target_link_uri).searchParams.get('obo_target')).toBe(
			originalTarget
		)
		expect(nonObjectBodyRequest.body).toBe('form data')
	})

	test('passes request-handler errors to Express and adapts an existing response', async () => {
		const expressApp = makeExpressApp()
		const providerServer = createLti13Provider(expressApp)
		const error = new Error('launch handler failed')
		const failingHandler = jest.fn().mockRejectedValue(error)
		const responseHandler = jest.fn((request, response) => response.html('existing html'))
		mockProviderOptions.httpHandler.registerRoute('/custom/launch', ['POST'], failingHandler)
		mockProviderOptions.httpHandler.registerRoute('/custom/response', ['POST'], responseHandler)
		await providerServer.start()

		const request = makeRequest({ body: null })
		const next = jest.fn()
		await findRoute(expressApp, 'POST', '/custom/launch').handler(request, makeResponse(), next)
		expect(request.body).toEqual({})
		expect(next).toHaveBeenCalledWith(error)

		const response = makeResponse({ html: jest.fn() })
		await findRoute(expressApp, 'POST', '/custom/response').handler(
			makeRequest(),
			response,
			jest.fn()
		)
		expect(response.html).toHaveBeenCalledWith('existing html')
		expect(responseHandler).toHaveBeenCalledWith(expect.any(Object), response)
	})

	test.each([
		'https://obo.example.test:8443/ltilaunch/',
		'https://other.example/view/draft-id',
		'https://obo.example.test:8443/not-a-view',
		'http://[',
		'https://obo.example.test:8443/view/%E0%A4%A'
	])('leaves a non-view login target unchanged: %s', async targetLinkUri => {
		const expressApp = makeExpressApp()
		const providerServer = createLti13Provider(expressApp)
		const handler = jest.fn()
		mockProviderOptions.httpHandler.registerRoute('/lti/login', ['GET'], handler)
		await providerServer.start()

		const request = makeRequest({ query: { target_link_uri: targetLinkUri } })
		await findRoute(expressApp, 'GET', '/lti/login').handler(request, makeResponse(), jest.fn())

		expect(request.query.target_link_uri).toBe(targetLinkUri)
		expect(handler).toHaveBeenCalled()
	})

	test('redirects a resource-link course-navigation launch to the dashboard', async () => {
		createLti13Provider(makeExpressApp())
		const onResourceLink = mockProvider.onResourceLink.mock.calls[0][0]
		const request = makeRequest({ currentUser: mockUser })
		const response = makeResponse()

		await onResourceLink(makeContext('https://obo.example.test:8443/ltilaunch/'), request, response)

		expect(response.redirect).toHaveBeenCalledWith('/dashboard')
		expect(request.requireCurrentDocument).not.toHaveBeenCalled()
		expect(oboEvents.emit).toHaveBeenCalledWith('server:lti:user_launch', mockUser)
	})

	test('falls back to the platform user ID when the configured username claim is missing', async () => {
		createLti13Provider(makeExpressApp())
		const onResourceLink = mockProvider.onResourceLink.mock.calls[0][0]
		const context = makeContext('https://obo.example.test:8443/ltilaunch/')
		context.idToken.platform.lis = {}

		await onResourceLink(context, makeRequest(), makeResponse())

		expect(User).toHaveBeenLastCalledWith(expect.objectContaining({ username: 'platform-user-id' }))
	})

	test('uses the platform user ID when no username claim is configured', async () => {
		const originalUsernameParam = config.lti.usernameParam
		config.lti.usernameParam = null
		try {
			createLti13Provider(makeExpressApp())
			const onResourceLink = mockProvider.onResourceLink.mock.calls[0][0]
			await onResourceLink(
				makeContext('https://obo.example.test:8443/ltilaunch/'),
				makeRequest({ currentUser: mockUser }),
				makeResponse()
			)
			expect(User).toHaveBeenLastCalledWith(
				expect.objectContaining({ username: 'platform-user-id' })
			)
		} finally {
			config.lti.usernameParam = originalUsernameParam
		}
	})

	test('uses the original view target to create a student visit', async () => {
		createLti13Provider(makeExpressApp())
		const onResourceLink = mockProvider.onResourceLink.mock.calls[0][0]
		const originalTarget = 'https://obo.example.test:8443/view/draft-id/page?score_import=true'
		const stableTarget = new URL('https://obo.example.test:8443/ltilaunch/')
		stableTarget.searchParams.set('obo_target', originalTarget)
		const request = makeRequest({ visitOptions: { isScoreImportable: true } })
		const response = makeResponse()

		await onResourceLink(makeContext(stableTarget.toString()), request, response)

		expect(request.params).toMatchObject({ draftId: 'draft-id', score_import: 'true' })
		expect(db.one).toHaveBeenCalledWith(
			expect.stringContaining('INSERT INTO launches'),
			expect.objectContaining({ draftId: 'draft-id', userId: 'user-id' })
		)
		expect(Visit.createVisit).toHaveBeenCalledWith(
			'user-id',
			'draft-id',
			'resource-link-id',
			'launch-id',
			expect.objectContaining({ isScoreImportable: true })
		)
		expect(response.redirect).toHaveBeenCalledWith('/view/draft-id/visit/visit-id')
	})

	test('creates a student visit when no request-specific visit options are present', async () => {
		createLti13Provider(makeExpressApp())
		const onResourceLink = mockProvider.onResourceLink.mock.calls[0][0]
		const request = makeRequest()
		const response = makeResponse()

		await onResourceLink(
			makeContext('https://obo.example.test:8443/view/draft-id'),
			request,
			response
		)

		expect(Visit.createVisit).toHaveBeenCalledWith(
			'user-id',
			'draft-id',
			'resource-link-id',
			'launch-id',
			{}
		)
	})

	test('uses the draft ID as the resource link and redirects non-students to preview', async () => {
		createLti13Provider(makeExpressApp())
		const onResourceLink = mockProvider.onResourceLink.mock.calls[0][0]
		const context = makeContext('https://obo.example.test:8443/view/draft-id')
		delete context.idToken.launch.resource
		mockUser.hasPermission.mockReturnValue(false)
		const request = makeRequest()
		const response = makeResponse()

		await onResourceLink(context, request, response)

		expect(response.redirect).toHaveBeenCalledWith('/preview/draft-id')
		expect(request.requireCurrentDocument).toHaveBeenCalled()
		expect(Visit.createVisit).not.toHaveBeenCalled()
		expect(db.one).not.toHaveBeenCalled()
	})

	test('treats a malformed launch target as a course-navigation launch', async () => {
		createLti13Provider(makeExpressApp())
		const onResourceLink = mockProvider.onResourceLink.mock.calls[0][0]
		const response = makeResponse()

		await onResourceLink(makeContext('http://['), makeRequest({ currentUser: mockUser }), response)

		expect(response.redirect).toHaveBeenCalledWith('/dashboard')
	})

	test.each([undefined, 'https://other.example/view/draft-id'])(
		'treats a missing or foreign launch target as course navigation',
		async target => {
			createLti13Provider(makeExpressApp())
			const onResourceLink = mockProvider.onResourceLink.mock.calls[0][0]
			const response = makeResponse()

			await onResourceLink(makeContext(target), makeRequest({ currentUser: mockUser }), response)

			expect(response.redirect).toHaveBeenCalledWith('/dashboard')
		}
	)

	test('rejects a failed session save while creating a student visit', async () => {
		createLti13Provider(makeExpressApp())
		const onResourceLink = mockProvider.onResourceLink.mock.calls[0][0]
		const request = makeRequest({
			session: { save: callback => callback(new Error('session save failed')) }
		})
		const response = makeResponse()

		await expect(
			onResourceLink(makeContext('https://obo.example.test:8443/view/draft-id'), request, response)
		).rejects.toThrow('session save failed')
	})

	test.each([[true, false], [false, true]])(
		'does not redirect a handled course-navigation response (%s, %s)',
		async (headersSent, responseHandled) => {
			createLti13Provider(makeExpressApp())
			const onResourceLink = mockProvider.onResourceLink.mock.calls[0][0]
			const request = makeRequest({ currentUser: mockUser, responseHandled })
			const response = makeResponse({ headersSent })

			await onResourceLink(
				makeContext('https://obo.example.test:8443/ltilaunch/'),
				request,
				response
			)

			expect(response.redirect).not.toHaveBeenCalled()
		}
	)

	test('stores picker launch data and displays the deep-linking selector', async () => {
		createLti13Provider(makeExpressApp())
		const onDeepLinking = mockProvider.onDeepLinking.mock.calls[0][0]
		const context = makeContext('https://obo.example.test:8443/ltilaunch/')
		const request = makeRequest()
		const response = makeResponse()

		await onDeepLinking(context, request, response)

		expect(insertEvent).toHaveBeenCalledWith(
			expect.objectContaining({ action: 'lti:pickerLaunch', userId: 'user-id' })
		)
		expect(showModuleSelector).toHaveBeenCalledWith(context, request, response)
	})

	test.each([{ headersSent: true }, { responseHandled: true }])(
		'does not display the selector for an already handled deep-link response',
		async responseOptions => {
			createLti13Provider(makeExpressApp())
			const onDeepLinking = mockProvider.onDeepLinking.mock.calls[0][0]
			const request = makeRequest({ responseHandled: responseOptions.responseHandled })
			const response = makeResponse({ headersSent: responseOptions.headersSent })

			await onDeepLinking(
				makeContext('https://obo.example.test:8443/ltilaunch/'),
				request,
				response
			)

			expect(showModuleSelector).not.toHaveBeenCalled()
		}
	)

	test.each([['1', '1', true], ['0', '0', false]])(
		'creates the selected deep-link content item (assignment=%s)',
		async (isAssignment, allowGradeImport, isGraded) => {
			const expressApp = makeExpressApp()
			createLti13Provider(expressApp)
			const route = expressApp.routes.find(entry => entry.path === '/lti/1p3/resource_selection')
			const createDeepLinkingForm = jest.fn().mockResolvedValue('deep-link-form')
			mockProvider.getLaunchContext.mockResolvedValue({ deepLinking: { createDeepLinkingForm } })
			const response = makeResponse()

			await route.handlers[1](
				{
					body: {
						selectedDraft: JSON.stringify({ draftId: 'draft-id', title: 'Draft title' }),
						isAssignment,
						allowGradeImport,
						launchContext: 'signed-launch-context'
					}
				},
				response
			)

			const [contentItems] = createDeepLinkingForm.mock.calls[0]
			expect(contentItems[0].url).toBe(
				`https://obo.example.test:8443/view/draft-id?score_import=${isGraded ? 'true' : 'false'}`
			)
			expect(contentItems[0].lineItem).toEqual(
				isGraded ? { scoreMaximum: 100, label: 'Draft title' } : undefined
			)
			expect(response.set).toHaveBeenCalledWith('Content-Type', 'text/html')
			expect(response.send).toHaveBeenCalledWith('deep-link-form')
		}
	)

	test('leaves an empty resource-selection request unanswered', async () => {
		const expressApp = makeExpressApp()
		createLti13Provider(expressApp)
		const route = expressApp.routes.find(entry => entry.path === '/lti/1p3/resource_selection')
		const response = makeResponse()

		await route.handlers[1]({ body: null }, response)

		expect(mockProvider.getLaunchContext).not.toHaveBeenCalled()
		expect(response.send).not.toHaveBeenCalled()
	})

	test('starts the provider once and logs failed initialization', async () => {
		const providerServer = createLti13Provider(makeExpressApp())
		await providerServer.start()
		await providerServer.start()
		expect(mockProvider.listen).toHaveBeenCalledTimes(1)

		const failedProviderServer = createLti13Provider(makeExpressApp())
		const error = new Error('provider failed to start')
		mockProvider.listen.mockRejectedValueOnce(error)
		await expect(failedProviderServer.start()).rejects.toBe(error)
		await Promise.resolve()
		expect(logger.error).toHaveBeenCalledWith('LTI 1.3 provider initialization failed', error)
	})
})
