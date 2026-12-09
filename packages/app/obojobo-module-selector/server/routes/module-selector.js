const router = require('express').Router() // eslint-disable-line new-cap
const ltiLaunch = require('obojobo-express/server/express_lti_launch')
const allowImportDefault = require('obojobo-express/server/config').general.allowImportDefault
const { requireCanViewEditor } = require('obojobo-express/server/express_validators')

const passLti13LaunchToProvider = (req, res, next) => {
	if (typeof req.body?.id_token === 'string' && typeof req.body?.state === 'string') {
		return next('route')
	}
	next()
}

const showModuleSelector = (req, res) => {
	try {
		let returnUrl = null // REQUIRED: will hold the return url sent via LTI
		let isAssignment = false // In Canvas, this can be an assignment or a content module
		if (req.lti && req.lti.body) {
			returnUrl = req.lti.body.content_item_return_url || null

			returnUrl = req.lti.body.ext_content_return_url || returnUrl

			if (req.lti.body.ext_lti_assignment_id) {
				isAssignment = true
			}
		}

		if (returnUrl === null) {
			throw 'Unknown return url for assignment selection'
		}

		let opaqueData = req.lti.body.data || ''
		if (opaqueData) {
			opaqueData = opaqueData.replace(/"/gi, '\\"')
		}

		res.render('module-selector', { returnUrl, isAssignment, allowImportDefault, opaqueData })
	} catch (error) {
		res.unexpected(error)
	}
}

// mounted as /lti/canvas/resource_selection
router
	.route('/canvas/resource_selection')
	.post([passLti13LaunchToProvider, ltiLaunch.assignmentSelection, requireCanViewEditor])
	.post(showModuleSelector)

// mounted as /lti/canvas/editor_button
router
	.route('/canvas/editor_button')
	.post([ltiLaunch.assignmentSelection, requireCanViewEditor])
	.post(showModuleSelector)

module.exports = router
