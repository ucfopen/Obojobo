const allowImportDefault = require('obojobo-express/server/config').general.allowImportDefault

const showModuleSelector = (context, req, res) => {
	try {
		const returnUrl = '/lti/1p3/resource_selection'
		const isAssignment = context.idToken.launch?.custom?.picker_mode === 'assignment'
		const launchContext = context?.ltik || ''

		res.render('module-selector', { returnUrl, isAssignment, allowImportDefault, launchContext })
	} catch (error) {
		res.unexpected(error)
	}
}

module.exports = showModuleSelector
