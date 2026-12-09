/*
 OBOJOBO Express Middleware

 Install into your own express app using:
 app.use(require('server/obo_express'))
 Your parent express app will need:
   * a session handler
   * a body parser (if using 'body-parser', make sure json options is set to 1mb or higher)
   * a view engine that parses .pug
*/
const path = require('path')
const basePath = path.resolve(`${__dirname}/../`)
global.oboRequire = name => require(`${basePath}/${name}`)
const express = require('express')
const app = express()
const responseDecorator = oboRequire('server/express_response_decorator')
const loadBalancerHelperMiddleware = oboRequire('server/express_load_balancer_helper')
const currentUserMiddleware = oboRequire('server/express_current_user')
const currentDocumentMiddleware = oboRequire('server/express_current_document')
const currentVisitMiddleware = oboRequire('server/express_current_visit')
const registerChunks = oboRequire('server/express_register_chunks')

oboRequire('server/viewer/viewer_events')
// when the parent app is mounted
app.on('mount', parentApp => {
	// =========== MIDDLEWARE ===========
	parentApp.use(loadBalancerHelperMiddleware)
	parentApp.use(currentUserMiddleware)
	parentApp.use(currentVisitMiddleware)
	parentApp.use(currentDocumentMiddleware)
	parentApp.use('/', responseDecorator)

	// =========== ROUTING & CONTROLLERS ===========
	parentApp.use('/preview', oboRequire('server/routes/preview'))
	parentApp.use('/view', oboRequire('server/routes/viewer'))
	parentApp.use('/editor', oboRequire('server/routes/editor'))
	parentApp.use('/lti', oboRequire('server/routes/lti'))
	parentApp.use('/api/drafts', oboRequire('server/routes/api/drafts'))
	parentApp.use('/api/events', oboRequire('server/routes/api/events'))
	parentApp.use('/api/media', oboRequire('server/routes/api/media'))
	parentApp.use('/api/visits', oboRequire('server/routes/api/visits'))
	parentApp.use('/api/locks', oboRequire('server/routes/api/locks'))
	parentApp.use('/profile', oboRequire('server/routes/profile'))

	// =========== REGISTER OBOJOBO DRAFT CHUNKS ===========
	registerChunks(parentApp)

	// The parent middleware is now registered, and this same mount path is used in production and
	// webpack development. Create Ltijs's routes on the Obojobo sub-app, then initialize its backend.
	// The custom HTTP handler gates Ltijs requests on readiness instead of awaiting this mount event.
	const lti13Provider = oboRequire('server/lti1p3_provider')(parentApp)
	lti13Provider.start()
})

module.exports = app
