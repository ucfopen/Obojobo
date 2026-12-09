jest.unmock('express')
jest.mock('obojobo-express/server/config', () => ({
	general: { allowImportDefault: false }
}))
jest.mock('obojobo-express/server/express_lti_launch', () => ({
	assignmentSelection: (req, res, next) => next()
}))
jest.mock('obojobo-express/server/express_validators', () => ({
	requireCanViewEditor: (req, res, next) => next()
}))

const express = require('express')
const bodyParser = require('body-parser')
const request = require('supertest')
const moduleSelectorRoutes = require('../../../obojobo-module-selector/server/routes/module-selector')

const app = express()
app.use(bodyParser.json())
app.use('/lti', moduleSelectorRoutes)
app.post('/lti/canvas/resource_selection', (req, res) => res.status(200).send('LTI 1.3 launch'))

describe('LTI 1.3 module selector route compatibility', () => {
	test('passes LTI 1.3 launches through to the provider', async () => {
		const response = await request(app)
			.post('/lti/canvas/resource_selection')
			.send({ id_token: 'signed-id-token', state: 'signed-state' })

		expect(response.statusCode).toBe(200)
		expect(response.text).toBe('LTI 1.3 launch')
	})
})
