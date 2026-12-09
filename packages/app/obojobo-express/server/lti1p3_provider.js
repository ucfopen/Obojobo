const cors = require('cors')
const { Provider } = require('ltijs')

const config = oboRequire('server/config')
const db = oboRequire('server/db')
const insertEvent = oboRequire('server/insert_event')
const logger = oboRequire('server/logger')
const oboEvents = oboRequire('server/obo_events')

const PostgresDatabaseManager = require('./lti1p3_database_manager')

const User = oboRequire('server/models/user')
const Visit = oboRequire('server/models/visit')
const { requireCanViewEditor } = oboRequire('server/express_validators')
const showModuleSelector = require('obojobo-module-selector/server/lti1p3/module-selector')

const LTI_LOGIN_ROUTE = '/lti/login'
const LTI_LAUNCH_ROUTE = '/ltilaunch/'
const LTI_KEYSET_ROUTE = '/.well-known/jwks.json'
const LEGACY_LTI13_LAUNCH_ROUTES = [
	'/lti/canvas/course_navigation',
	'/lti/canvas/resource_selection'
]
const VIEW_LAUNCH_PATTERN = /^\/view\/([^/]+)(?:\/([^/]+))?\/?$/
const publicBaseUrl = config.lti.oboBasePublicUrl.replace(/\/+$/, '')
const publicUrl = new URL(publicBaseUrl)
const publicBaseOrigin = publicUrl.origin
const publicBaseDomain = publicUrl.hostname
const stableLaunchUrl = `${publicBaseUrl}${LTI_LAUNCH_ROUTE}`
let activeProvider = null

const saveSessionPromise = req =>
	new Promise((resolve, reject) => {
		req.session.save(error => {
			if (error) reject(error)
			else resolve()
		})
	})

// creates / loads user based on lti launch data
// clears all previous sessions created for this user
// saves the current user id to the session
const userFromLaunchToken = (req, token) => {
	// the target username property could be nested to any depth within the launch token
	// expect a dot-separated path to the target property and traverse the token to that path
	let targetProp = null
	if (config.lti.usernameParam) {
		const targetPropChain = config.lti.usernameParam.split('.')
		// establish the token as the top level
		targetProp = token
		for (const prop of targetPropChain) {
			if (targetProp?.[prop]) {
				targetProp = targetProp[prop]
			} else {
				// abandon early if the property is not found or empty
				targetProp = null
				break
			}
		}
	}
	const username = targetProp ?? token.user.id

	// Save/Create the user
	const newUser = new User({
		username,
		email: token.user.email,
		firstName: token.user.givenName,
		lastName: token.user.familyName,
		roles: token.user.roles
	})

	return newUser
		.saveOrCreate()
		.then(() => {
			// if the user wasn't already logged in here
			// invalidate all other sessions for this user
			// prevents clearing the current session
			// eslint-disable-next-line eqeqeq
			if (!req.currentUser || req.currentUser.id != newUser.id) {
				return User.clearSessionsForUserById(newUser.id)
			}
		})
		.then(() => {
			req.setCurrentUser(newUser)
			return saveSessionPromise(req)
		})
		.then(() => {
			oboEvents.emit('server:lti:user_launch', newUser)
		})
		.then(() => newUser)
}

const storeLtiPickerLaunchEvent = (user, ip, payload) => {
	return insertEvent({
		action: 'lti:pickerLaunch',
		actorTime: new Date().toISOString(),
		isPreview: false,
		payload: payload,
		userId: user.id,
		ip,
		metadata: {},
		eventVersion: '2.0.0',
		draftId: null,
		contentId: null
	})
}

const parseViewLaunchTarget = targetLinkUri => {
	if (typeof targetLinkUri !== 'string') return null

	try {
		const url = new URL(targetLinkUri, `${publicBaseOrigin}/`)
		if (url.origin !== publicBaseOrigin) return null

		const match = url.pathname.match(VIEW_LAUNCH_PATTERN)
		if (!match) return null

		return {
			url,
			draftId: decodeURIComponent(match[1]),
			page: match[2] ? decodeURIComponent(match[2]) : null
		}
	} catch (error) {
		return null
	}
}

// LTI 1.3 requires all launch URLs to be explicitly whitelisted, view URLs are variable
// detect module view URLs from LTI launches and rewrite them to the defined launch URL
const rewriteViewTargetUrls = request => {
	const bodyTarget =
		request.body && typeof request.body.target_link_uri === 'string'
			? request.body.target_link_uri
			: null
	const queryTarget =
		request.query && typeof request.query.target_link_uri === 'string'
			? request.query.target_link_uri
			: null
	const target = parseViewLaunchTarget(bodyTarget || queryTarget)
	// don't need to change anything if not trying to hit a module view URL
	if (!target) return

	const stableTarget = new URL(stableLaunchUrl)
	// retain the original target URL so we can do all the stuff we need to do with it
	stableTarget.searchParams.set('obo_target', target.url.toString())
	const rewrittenTarget = stableTarget.toString()
	request.query.target_link_uri = rewrittenTarget
	if (request.body && typeof request.body === 'object') {
		request.body.target_link_uri = rewrittenTarget
	}
}

const parseViewTargetFromLaunch = context => {
	const targetLinkUri = context.idToken.launch.target
	if (typeof targetLinkUri !== 'string') return null

	try {
		const launchTarget = new URL(targetLinkUri, `${publicBaseOrigin}/`)

		if (launchTarget.origin !== publicBaseOrigin) return null
		if (launchTarget.pathname === LTI_LAUNCH_ROUTE) {
			return parseViewLaunchTarget(launchTarget.searchParams.get('obo_target'))
		}

		return parseViewLaunchTarget(launchTarget.toString())
	} catch (error) {
		return null
	}
}

const storeLti13Launch = async (
	draftDocument,
	user,
	ip,
	resourceLinkId,
	context,
	scoreImportable
) => {
	const result = await db.one(
		`
		INSERT INTO launches
		(draft_id, draft_content_id, user_id, type, lti_key, data)
		VALUES ($[draftId], $[contentId], $[userId], 'lti', $[ltiKey], $[data])
		RETURNING id`,
		{
			draftId: draftDocument.draftId,
			contentId: draftDocument.contentId,
			userId: user.id,
			ltiKey: context.idToken.platform.clientId,
			data: {
				...context.rawIdToken,
				obojoboLti1p3: {
					launchContext: context.ltik,
					lineItemId: context.idToken.services.assignmentAndGrades.lineItemId || null,
					scoreImportable
				}
			}
		}
	)

	await insertEvent({
		action: 'lti:launch',
		actorTime: new Date().toISOString(),
		isPreview: false,
		payload: { launchId: result.id, resourceLinkId },
		userId: user.id,
		ip,
		metadata: {},
		eventVersion: '1.0.0',
		draftId: draftDocument.draftId,
		contentId: draftDocument.contentId
	})

	return result.id
}

const buildRequest = req => {
	// Ltijs mutates request.query during launch processing. Make its value writable on the original
	// Express request so middleware-added helpers, session state, and the request identity survive.
	Object.defineProperty(req, 'query', {
		value: Object.assign({}, req.query),
		writable: true,
		enumerable: true,
		configurable: true
	})
	if (!req.body) req.body = {}
	return req
}

const buildResponse = res => {
	// Preserve the Express response and Ltijs's html() convenience method.
	if (typeof res.html !== 'function') {
		res.html = content => res.type('html').send(content)
	}
	return res
}

const createLti13Provider = expressApp => {
	let readyPromise

	// Match Ltijs's default HTTP handler protections while registering its routes on Obojobo's
	// Express 4 application instead of creating an Express 5 listener on a separate port.
	expressApp.use('/lti', cors({ origin: true, credentials: true }))

	const httpHandler = {
		registerRoute(routePath, methods, handler) {
			methods.forEach(method => {
				expressApp[method.toLowerCase()](routePath, async (req, res, next) => {
					if (!readyPromise) {
						res.status(503).json({ error: 'LTI provider is not initialized' })
						return
					}

					try {
						await readyPromise
						const request = buildRequest(req)
						if (routePath === LTI_LOGIN_ROUTE) rewriteViewTargetUrls(request)
						await handler(request, buildResponse(res))
					} catch (error) {
						next(error)
					}
				})
			})
		},
		// The parent Express server owns the listener. Ltijs still calls this after initializing its
		// persistence and cache backends, but it must not bind its own port.
		listen: async () => {},
		close: async () => {}
	}

	const providerOptions = {
		databaseManager: new PostgresDatabaseManager(),
		httpHandler,
		routes: {
			loginRoute: LTI_LOGIN_ROUTE,
			launchRoute: LTI_LAUNCH_ROUTE,
			keysetRoute: LTI_KEYSET_ROUTE
		}
	}
	providerOptions.dynamicRegistration = {
		name: 'ObojoboNext',
		url: config.lti.oboBasePublicUrl, // registration url will resolve to 'base_url/lti/register'
		customParameters: {
			roles: '$Canvas.membership.roles',
			term_id: '$Canvas.term.id',
			login_id: '$Canvas.user.loginId',
			term_end: '$Canvas.term.endAt',
			course_id: '$Canvas.course.id',
			term_name: '$Canvas.term.name',
			canvas_url: '$Canvas.api.baseUrl',
			term_start: '$Canvas.term.startAt',
			redirect_url: config.lti.oboBasePublicUrl + '/ltilaunch/',
			course_status: '$Canvas.course.workflowState',
			user_canvas_id: '$Canvas.user.id',
			course_account_name: '$Canvas.account.name',
			course_enroll_status: '$Canvas.enrollment.enrollmentState',
			course_sis_account_id: '$Canvas.course.sisSourceId',
			course_canvas_account_id: '$Canvas.account.id',
			masquerade_user_canvas_id: '$Canvas.masqueradingUser.id'
		},
		autoActivate: true,
		useDeepLinking: true
	}

	const provider = new Provider(providerOptions)
	LEGACY_LTI13_LAUNCH_ROUTES.forEach(route => {
		provider.launchService.registerLaunchRoute(route)
	})
	activeProvider = provider

	// would be nice to provide these in the providerOptions.dynamicRegistration object, but
	//  we want to differentiate between assignment and module item deep linking contexts and
	//  that approach will only let us define a single deep linking message for all contexts
	// so as long as the initial dynamic registration request is picked up we can send whatever
	//  we want using this overridde
	provider.onDynamicRegistration(async (request, response) => {
		const launchUrl = stableLaunchUrl

		const html = await provider.dynamicRegistrationService.register(
			request.query.openid_configuration,
			request.query.registration_token,
			{
				['https://purl.imsglobal.org/spec/lti-tool-configuration']: {
					description: 'Advanced Learning Modules',
					label: 'ObojoboNext',
					// Canvas uses the tool domain for LTI 1.1 -> 1.3 migration matching.
					domain: publicBaseDomain,
					target_link_uri: launchUrl,
					messages: [
						{
							type: 'LtiResourceLinkRequest',
							placements: ['course_navigation'],
							target_link_uri: launchUrl,
							display_type: 'in_nav_context',
							default: 'disabled'
						},
						{
							type: 'LtiDeepLinkingRequest',
							label: 'ObojoboNext Module (gradebook synced)',
							placements: ['assignment_selection'],
							target_link_uri: launchUrl,
							custom_parameters: {
								picker_mode: 'assignment'
							},
							selection_width: '700',
							selection_height: '600'
						},
						{
							type: 'LtiDeepLinkingRequest',
							label: 'ObojoboNext Module (no gradebook sync)',
							placements: ['link_selection'],
							target_link_uri: launchUrl,
							custom_parameters: {
								picker_mode: 'module'
							},
							selection_width: '700',
							selection_height: '600'
						}
					]
				}
			}
		)
		response.html(html)
	})

	provider.onResourceLink(async (context, request, response) => {
		const user = await userFromLaunchToken(request, context.idToken)
		const viewTarget = parseViewTargetFromLaunch(context)

		// A course-navigation launch has no resource-specific viewer target.
		if (!viewTarget) {
			await requireCanViewEditor(request, response, () => {})
			if (!response.headersSent && !request.responseHandled) response.redirect('/dashboard')
			return
		}

		request.params = {
			...request.params,
			draftId: viewTarget.draftId,
			score_import: viewTarget.url.searchParams.get('score_import')
		}
		request.query = {
			...request.query,
			score_import: viewTarget.url.searchParams.get('score_import')
		}

		const currentDocument = await request.requireCurrentDocument()
		const resourceLinkId = context.idToken.launch.resource?.id || viewTarget.draftId
		if (!user.hasPermission('canViewAsStudent')) {
			response.redirect(`/preview/${viewTarget.draftId}`)
			return
		}

		oboEvents.emit(Visit.EVENT_BEFORE_NEW_VISIT, { req: request })
		const nodeVisitOptions = request.visitOptions || {}
		const launchId = await storeLti13Launch(
			currentDocument,
			user,
			request.connection.remoteAddress,
			resourceLinkId,
			context,
			nodeVisitOptions.isScoreImportable === true
		)

		const { visitId, deactivatedVisitIds } = await Visit.createVisit(
			user.id,
			currentDocument.draftId,
			resourceLinkId,
			launchId,
			nodeVisitOptions
		)
		await insertEvent({
			action: 'visit:create',
			actorTime: new Date().toISOString(),
			userId: user.id,
			ip: request.connection.remoteAddress,
			metadata: {},
			draftId: currentDocument.draftId,
			contentId: currentDocument.contentId,
			isPreview: false,
			payload: { visitId, deactivatedVisitIds },
			resourceLinkId,
			eventVersion: '1.2.0',
			visitId
		})
		await saveSessionPromise(request)

		response.redirect(`/view/${viewTarget.draftId}/visit/${visitId}`)
	})

	provider.onDeepLinking(async (context, request, response) => {
		await userFromLaunchToken(request, context.idToken)
		await requireCanViewEditor(request, response, () => {})

		storeLtiPickerLaunchEvent(
			request.currentUser,
			request.connection.remoteAddress,
			context.idToken
		)

		if (!response.headersSent && !request.responseHandled) {
			showModuleSelector(context, request, response)
		}
	})

	expressApp
		.route('/lti/1p3/resource_selection')
		.post([requireCanViewEditor])
		.post(async (req, res) => {
			if (req.body) {
				const draftObj = JSON.parse(req.body.selectedDraft)
				const isAssignment = Boolean(parseInt(req.body.isAssignment, 10))
				const allowGradeImport = Boolean(parseInt(req.body.allowGradeImport, 10))
				const launchUrl =
					config.lti.oboBasePublicUrl +
					'/view/' +
					draftObj.draftId +
					'?score_import=' +
					(allowGradeImport ? 'true' : 'false')
				const contentItems = [
					{
						type: 'ltiResourceLink',
						title: isAssignment
							? draftObj.title
							: draftObj.title + " (doesn't send scores to gradebook)",
						url: launchUrl
					}
				]
				// informs AGS to create a line item for the selected resource
				if (isAssignment) {
					contentItems[0].lineItem = {
						scoreMaximum: 100,
						label: draftObj.title
					}
				}

				const context = await provider.getLaunchContext(req.body.launchContext)
				const form = await context.deepLinking.createDeepLinkingForm(contentItems)

				res.set('Content-Type', 'text/html')
				res.send(form)
			} else {
				// need to figure out how to send an error response here
			}
		})

	return {
		provider,
		start() {
			if (!readyPromise) {
				readyPromise = provider.listen({ silent: true })
				readyPromise.catch(error => {
					logger.error('LTI 1.3 provider initialization failed', error)
				})
			}
			return readyPromise
		}
	}
}

createLti13Provider.getProvider = () => activeProvider

module.exports = createLti13Provider
