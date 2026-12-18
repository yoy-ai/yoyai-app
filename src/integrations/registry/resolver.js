const { getCapabilityDescriptor, listCapabilityDescriptors } = require("./catalog");
const { normalizeConnectionState } = require("./connection-state");
const { getApprovalPolicy } = require("./approval-policy");

function inferDisplayGroup(descriptor) {
  if (descriptor?.ui?.displayGroup) return descriptor.ui.displayGroup;
  switch (descriptor?.domain || descriptor?.category) {
    case "communication":
      return "Communication";
    case "scheduling":
      return "Scheduling";
    case "knowledge":
      return "Knowledge";
    case "tasks":
      return "Tasks";
    case "browser":
      return "Browser";
    case "workflow":
      return "Workflows";
    default:
      return "Capabilities";
  }
}

function normalizeAction(descriptor, action) {
  const approvalPolicy = getApprovalPolicy(descriptor.id, action.id);
  return {
    ...action,
    currentStatus: action.currentStatus || action.availability || descriptor.maturity || "partial",
    defaultRiskTier: Number.isFinite(action.defaultRiskTier) ? action.defaultRiskTier : action.approvalRequired ? 2 : 0,
    approvalPolicy,
    executionMode: action.executionMode || descriptor.executionMode || descriptor.mode || "api",
  };
}

function resolveIntegrationDescriptor(id, manager) {
  const descriptor = getCapabilityDescriptor(id);
  if (!descriptor) return null;
  const connector = manager?.connectors?.get?.(id) || null;
  return {
    ...descriptor,
    executionMode: descriptor.executionMode || descriptor.mode || "api",
    ownershipModel: descriptor.ownershipModel || "mixed",
    statusNote: descriptor.statusNote || descriptor.scopeSummary || "",
    primaryProviders: Array.isArray(descriptor.primaryProviders) ? descriptor.primaryProviders : [descriptor.id],
    ui: {
      displayGroup: inferDisplayGroup(descriptor),
      recommended: !!descriptor?.ui?.recommended,
      priority: Number.isFinite(descriptor?.ui?.priority) ? descriptor.ui.priority : 999,
      badge: descriptor?.ui?.badge || null,
      icon: descriptor?.ui?.icon || null,
      setupHint: descriptor?.ui?.setupHint || null,
      nextStepHint: descriptor?.ui?.nextStepHint || null,
    },
    policy: {
      defaultApprovalMode: descriptor?.policy?.defaultApprovalMode || "none",
      defaultRiskTier: Number.isFinite(descriptor?.policy?.defaultRiskTier) ? descriptor.policy.defaultRiskTier : 0,
      sensitiveData: !!descriptor?.policy?.sensitiveData,
      externalImpact: !!descriptor?.policy?.externalImpact,
      approvalBoundaryNote: descriptor?.policy?.approvalBoundaryNote || null,
    },
    implementation: {
      providerSubstrate: Array.isArray(descriptor?.implementation?.providerSubstrate)
        ? descriptor.implementation.providerSubstrate
        : [],
      requiresOAuth: !!descriptor?.implementation?.requiresOAuth,
      requiresAgentIdentity: !!descriptor?.implementation?.requiresAgentIdentity,
      requiresApprovalFramework: !!descriptor?.implementation?.requiresApprovalFramework,
      requiresWorkflowEngine: !!descriptor?.implementation?.requiresWorkflowEngine,
      requiresRetrievalIndex: !!descriptor?.implementation?.requiresRetrievalIndex,
      notes: descriptor?.implementation?.notes || null,
    },
    connectionState: normalizeConnectionState(connector),
    actions: (descriptor.actions || []).map((action) => normalizeAction(descriptor, action)),
  };
}

function resolveAllIntegrationDescriptors(manager) {
  return listCapabilityDescriptors()
    .map((item) => resolveIntegrationDescriptor(item.id, manager))
    .filter(Boolean)
    .sort((a, b) => {
      const pa = a?.ui?.priority ?? 999;
      const pb = b?.ui?.priority ?? 999;
      if (pa !== pb) return pa - pb;
      return String(a.name || "").localeCompare(String(b.name || ""));
    });
}

module.exports = {
  resolveIntegrationDescriptor,
  resolveAllIntegrationDescriptors,
};
