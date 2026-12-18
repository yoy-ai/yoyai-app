const APPROVAL_POLICIES = {
  gmail: {
    sendEmail: {
      policyType: "always",
      riskLevel: "high",
      reason: "Sending email is an outbound action that must be approved.",
    },
  },
  outlook: {
    sendEmail: {
      policyType: "always",
      riskLevel: "high",
      reason: "Sending email is an outbound action that must be approved.",
    },
  },
  calendar: {
    updateEvent: {
      policyType: "conditional",
      riskLevel: "medium",
      reason: "Changing existing commitments may affect real schedules and attendees.",
    },
  },
  files: {
    moveFile: {
      policyType: "always",
      riskLevel: "high",
      reason: "Moving files changes user data structure and should be confirmed.",
    },
    renameFile: {
      policyType: "always",
      riskLevel: "medium",
      reason: "Renaming files changes user data structure and should be confirmed.",
    },
  },
  todoist: {
    bulkCreateTasks: {
      policyType: "conditional",
      riskLevel: "medium",
      reason: "Bulk task generation should be reviewed before creation.",
    },
  },
};

function getApprovalPolicy(integrationId, actionId) {
  return APPROVAL_POLICIES[integrationId]?.[actionId] || null;
}

module.exports = {
  APPROVAL_POLICIES,
  getApprovalPolicy,
};
