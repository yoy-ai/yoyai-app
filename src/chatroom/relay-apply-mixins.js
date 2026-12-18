// relay-apply-mixins.js — AME C634 (2026-11-06)
// 21 prototype-mixin apply calls carved byte-verbatim from relay.js L867-910 @ pin 96ee93025.
// Call ORDER is load-bearing (Z1 intercept chain warm-up). Config/Routing/PmHistory mixins,
// core/init wiring factories and pm-stream factory stay host-side. [f302] Config/Routing/PmHistory
// calls ARE part of this band (host has zero call sites — verified); their requires moved here too.
const { applyChannelMethods } = require("./relay-channel-methods");
const { applyAIMethods } = require("./relay-ai-methods");
const { applyLocalAIMethods } = require("./relay-local-ai-methods");
const { applySlashCommands } = require("./relay-slash-commands");
const { applySecurityMethods } = require("./relay-security-methods");
const { applyOperationalMethods } = require("./relay-operational-methods");
const { applyPromptMethods } = require("./relay-prompt-methods");
const { applyAttachmentMethods } = require("./relay-attachment-methods");
const { applyPmInterceptMethods } = require("./relay-pm-intercept");
const { applyPmFanoutMethods } = require("./relay-pm-fanout");
const { applyPmPipelineMethods } = require("./relay-pm-pipeline");
const { applyPmFallbackMethods } = require("./relay-pm-fallback");
const { applyPmDispatchMethods } = require("./relay-pm-dispatch");
const { applyPmRunMethods } = require("./relay-pm-run");
const { applyAutoLoopMethods } = require("./relay-autoloop-methods");
const { applyReceiveMessageMethods } = require("./relay-receivemessage-methods");
const { applyDesktopNotifyMethods } = require("./relay-desktop-notify");
const { applyMissionMethods } = require("./relay-mission-methods");
const { applyPmAcoMethods } = require("./relay-pm-aco");
const { applyPmUnifiedPromptMethods } = require("./relay-pm-unifiedprompt-family");
const { applyPmTransparencyMethods } = require("./relay-pm-transparency-family");
const { applyPmUserIntakeMethods } = require("./relay-pm-userintake-family");
const { applyConfigMethods } = require("./relay-config-methods");
const { applyPmRoutingMethods } = require("./relay-pm-routing");
const { applyPmHistoryMethods } = require("./relay-pm-history");
const { applyPmContextResetMethods } = require("./relay-pm-contextreset"); // C64 2026-11-18
const { applyPmPresenceMethods } = require("./relay-pm-presence"); // C65 2026-11-18 (row 5.0 CC knife)
const { applyPmCatchFamilyMethods } = require("./relay-pm-catchfamily"); // C66 2026-11-18 (row 5.0 CC knife)
// [f302] config/routing/pm-history requires moved WITH their calls into this band (host zero-residue).

function applyRelayPrototypeMixins(ChatroomRelay) {
  // Apply extracted config/context methods
  applyConfigMethods(ChatroomRelay.prototype);

  // Apply extracted channel/history methods
  applyChannelMethods(ChatroomRelay.prototype);

  // Apply extracted AI calling methods
  applyAIMethods(ChatroomRelay.prototype);

  // Apply extracted local AI + model utility methods
  applyLocalAIMethods(ChatroomRelay.prototype);

  applySlashCommands(ChatroomRelay.prototype);

  // Apply extracted security interception methods
  applySecurityMethods(ChatroomRelay.prototype);

  // Apply extracted operational routing methods
  applyOperationalMethods(ChatroomRelay.prototype);
  applyPromptMethods(ChatroomRelay.prototype);
  applyAttachmentMethods(ChatroomRelay.prototype);

  // Apply Z1 gate intercept chain (C57 — _processMessage warm-up knife)
  applyPmInterceptMethods(ChatroomRelay.prototype);

  // Apply Z1 topic routing (C58 — _processMessage split step 2/4)
  applyPmRoutingMethods(ChatroomRelay.prototype);
  applyPmPipelineMethods(ChatroomRelay.prototype);
  applyPmFallbackMethods(ChatroomRelay.prototype);
  applyPmDispatchMethods(ChatroomRelay.prototype);
  applyPmRunMethods(ChatroomRelay.prototype);
  applyAutoLoopMethods(ChatroomRelay.prototype);
  applyReceiveMessageMethods(ChatroomRelay.prototype);

  // Apply extracted desktop-notify methods (AME C490)
  applyDesktopNotifyMethods(ChatroomRelay.prototype);

  // Apply extracted mission-abort methods (AME C491)
  applyMissionMethods(ChatroomRelay.prototype);
  applyPmHistoryMethods(ChatroomRelay.prototype); // AME C507
  applyPmAcoMethods(ChatroomRelay.prototype); // AME C508
  applyPmUnifiedPromptMethods(ChatroomRelay.prototype); // AME C598
  applyPmTransparencyMethods(ChatroomRelay.prototype); // AME C599
  applyPmUserIntakeMethods(ChatroomRelay.prototype); // AME C601
  applyPmFanoutMethods(ChatroomRelay.prototype);
  applyPmContextResetMethods(ChatroomRelay.prototype); // C64 2026-11-18 (row 5.0 CC knife)
  applyPmPresenceMethods(ChatroomRelay.prototype); // C65 2026-11-18 (row 5.0 CC knife)
  applyPmCatchFamilyMethods(ChatroomRelay.prototype); // C66 2026-11-18 (row 5.0 CC knife)
}

module.exports = { applyRelayPrototypeMixins };
