const express = require('express')
const router = express.Router()
const insertEvent = oboRequire('server/insert_event')
const { assetForEnv, webpackAssetPath } = oboRequire('server/asset_resolver')
const {
	checkValidationRules,
	requireCurrentDocument,
	requireVisitId,
	requireCurrentVisit,
	requireCurrentUser
} = oboRequire('server/express_validators')

// lti launch view handled by LTI 1.3 provider

// MAIN VISIT ROUTE
// mounted as /view/:draftId/visit/:visitId
router
	.route('/:draftId/visit/:visitId*')
	.get([
		requireCurrentUser,
		requireCurrentDocument,
		requireVisitId,
		requireCurrentVisit,
		checkValidationRules
	])
	.get((req, res) => {
		return req.currentDocument
			.yell('internal:sendToClient', req, res)
			.then(() => {
				return insertEvent({
					action: 'viewer:open',
					actorTime: new Date().toISOString(),
					userId: req.currentUser.id,
					ip: req.connection.remoteAddress,
					metadata: {},
					draftId: req.currentDocument.draftId,
					contentId: req.currentDocument.contentId,
					visitId: req.params.visitId,
					payload: {
						visitId: req.params.visitId,
						isScoreImportable: req.currentDocument.score_importable
					},
					eventVersion: '1.2.0',
					isPreview: req.currentDocument.is_preview
				})
			})
			.then(() => {
				res.render('viewer', {
					assetForEnv,
					webpackAssetPath,
					draftTitle: req.currentDocument.getTitle()
				})
			})
			.catch(res.unexpected)
	})

module.exports = router
