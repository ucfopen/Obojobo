jest.mock('../../server/models/visit')
jest.mock('../../server/insert_event')
jest.mock(
	'../../server/asset_resolver',
	() => ({
		assetForEnv: path => path,
		webpackAssetPath: path => path
	}),
	{ virtual: true }
)
// make sure all Date objects use a static date
mockStaticDate()

jest.mock('../../server/db')
jest.unmock('fs') // need fs working for view rendering
jest.unmock('express') // we'll use supertest + express for this

// override requireCurrentUser to provide our own
let mockCurrentUser
let mockCurrentVisit
jest.mock('../../server/express_current_user', () => (req, res, next) => {
	req.requireCurrentUser = () => {
		req.currentUser = mockCurrentUser
		return Promise.resolve(mockCurrentUser)
	}
	req.getCurrentVisitFromRequest = () => {
		req.currentVisit = mockCurrentVisit
		return Promise.resolve()
	}
	next()
})

// ovveride requireCurrentDocument to provide our own
let mockCurrentDocument
jest.mock('../../server/express_current_document', () => (req, res, next) => {
	req.requireCurrentDocument = () => {
		if (!mockCurrentDocument) return Promise.reject()
		req.currentDocument = mockCurrentDocument
		return Promise.resolve(mockCurrentDocument)
	}
	res.render = jest
		.fn()
		.mockImplementation((template, message) =>
			res.send(`mock template rendered: ${template} with message: ${message}`)
		)
	next()
})

// setup express server
const request = require('supertest')
const express = require('express')
const app = express()
app.set('view engine', 'ejs')
app.set('views', __dirname + '../../../server/views/')
app.use(oboRequire('server/express_current_user'))
app.use(oboRequire('server/express_current_document'))
app.use('/', oboRequire('server/express_response_decorator'))
app.use('/', oboRequire('server/routes/viewer'))

describe('viewer route', () => {
	const insertEvent = oboRequire('server/insert_event')
	const VisitModel = oboRequire('server/models/visit')

	beforeEach(() => {
		mockCurrentVisit = { is_preview: false }
		mockCurrentUser = { id: 4, hasPermission: perm => perm === 'canViewAsStudent' }
		insertEvent.mockReset()
		VisitModel.fetchById.mockReset()
		VisitModel.fetchById.mockResolvedValue(mockCurrentVisit)
	})
	test('does not accept a direct launch POST to a view URL', async () => {
		const response = await request(app)
			.post(`/${validUUID()}/`)
			.type('application/x-www-form-urlencoded')

		expect(response.statusCode).toBe(404)
		expect(VisitModel.fetchById).not.toHaveBeenCalled()
	})

	test('view visit requires a current user', () => {
		expect.assertions(3)
		mockCurrentUser = null

		return request(app)
			.get('/' + validUUID() + '/visit/3')
			.then(response => {
				expect(response.header['content-type']).toContain('text/html')
				expect(response.statusCode).toBe(401)
				expect(response.text).toBe('Not Authorized')
			})
	})

	test('view visit requires a current document', () => {
		expect.assertions(2)

		mockCurrentDocument = null
		return request(app)
			.get('/' + validUUID() + '/visit/' + validUUID())
			.then(response => {
				expect(response.header['content-type']).toContain('text/html')
				expect(response.statusCode).toBe(404)
			})
	})

	test('view visit requires visitId be a UUID', () => {
		expect.assertions(3)
		mockCurrentDocument = { draftId: validUUID() }

		return request(app)
			.get('/' + validUUID() + '/visit/3')
			.then(response => {
				expect(response.header['content-type']).toContain('text/html')
				expect(response.statusCode).toBe(422)
				expect(response.text).toBe('Bad Input: visitId must be a valid UUID, got 3')
			})
	})

	test('view visit inserts viewer:open event', () => {
		expect.assertions(4)

		mockCurrentDocument = {
			draftId: validUUID(),
			getTitle: () => 'mock title',
			yell: jest.fn().mockResolvedValueOnce()
		}

		return request(app)
			.get('/' + validUUID() + '/visit/' + validUUID())
			.then(response => {
				expect(response.header['content-type']).toContain('text/html')
				expect(response.statusCode).toBe(200)
				expect(insertEvent).toHaveBeenCalledTimes(1)
				expect(insertEvent.mock.calls[0]).toMatchSnapshot()
			})
	})

	test('view visit renders viewer', () => {
		expect.assertions(3)
		mockCurrentDocument = {
			draftId: validUUID(),
			getTitle: () => 'mock title',
			yell: jest.fn().mockResolvedValueOnce(),
			root: {
				node: {
					content: {
						title: 'my-title'
					}
				}
			}
		}

		return request(app)
			.get('/' + validUUID() + '/visit/' + validUUID())
			.then(response => {
				expect(response.header['content-type']).toContain('text/html')
				expect(response.statusCode).toBe(200)
				expect(response.text).toBe('mock template rendered: viewer with message: [object Object]')
			})
	})

	test('view 500s when yell rejects and displays error', () => {
		expect.assertions(3)
		mockCurrentDocument = {
			draftId: validUUID(),
			yell: jest.fn().mockRejectedValueOnce('some-error')
		}

		return request(app)
			.get('/' + validUUID() + '/visit/' + validUUID())
			.then(response => {
				expect(response.header['content-type']).toContain('text/html')
				expect(response.statusCode).toBe(500)
				expect(response.text).toContain('some-error')
			})
	})

	test('view 500s when yell rejects and displays default error', () => {
		expect.assertions(3)
		mockCurrentDocument = {
			draftId: validUUID(),
			yell: jest.fn().mockRejectedValueOnce()
		}

		return request(app)
			.get('/' + validUUID() + '/visit/' + validUUID())
			.then(response => {
				expect(response.header['content-type']).toContain('text/html')
				expect(response.statusCode).toBe(500)
				expect(response.text).toContain('Server Error')
			})
	})
})
