// ============================================
// YOYAI Gusto Connector
// Auth: Bearer token
// Tools: list_employees, get_employee, list_departments, list_pay_periods,
//        get_payroll, list_time_off_requests, get_company, list_jobs
// ============================================

const BaseConnector = require("../base-connector");

class GustoConnector extends BaseConnector {
  constructor() {
    super("gusto", {
      name: "Gusto",
      category: "hr",
      authType: "oauth2",
      description: "Manage HR and payroll: employees, departments, pay periods, and time-off requests via Gusto.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Access Token",
          type: "password",
          placeholder: "Bearer token from Gusto OAuth",
          help: "Gusto Developer → OAuth → Generate access token for your company",
        },
        {
          key: "companyId",
          label: "Company ID",
          type: "text",
          placeholder: "12345",
          help: "Your Gusto company UUID or numeric ID",
        },
      ],
      tools: [
        {
          name: "list_employees",
          description: "List all employees in the company.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_employee",
          description: "Get details for a specific employee.",
          parameters: {
            type: "object",
            properties: { employee_id: { type: "string" } },
            required: ["employee_id"],
          },
        },
        {
          name: "list_departments",
          description: "List departments in the company.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_pay_periods",
          description: "List pay periods for the company.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_payroll",
          description: "Get details of a specific payroll run.",
          parameters: {
            type: "object",
            properties: { payroll_id: { type: "string" } },
            required: ["payroll_id"],
          },
        },
        {
          name: "list_time_off_requests",
          description: "List time-off requests for the company.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_company",
          description: "Get company details.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_jobs",
          description: "List jobs for a specific employee.",
          parameters: {
            type: "object",
            properties: { employee_id: { type: "string" } },
            required: ["employee_id"],
          },
        },
      ],
    });
  }

  _apiRequest(method, path, body = null) {
    const postData = body ? JSON.stringify(body) : "";
    const options = {
      hostname: "api.gusto.com",
      path: `/v1${path}`,
      method: method,
      headers: {
        Authorization: `Bearer ${this.credentials.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
    };
    // Transport owner: BaseConnector._requestJson.
    return this._requestJson(options, {
      payload: postData,
      timeoutMs: 15000,
      invalidMsg: "Invalid Gusto API response",
      timeoutMsg: "Gusto API timeout",
      errorOf: BaseConnector.errorOfEnvelope("message", "errors"),
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.accessToken || !this.credentials?.companyId) {
        return {
          success: false,
          message: "Access token and company ID are required.",
        };
      }
      const d = await this._apiRequest("GET", `/companies/${this.credentials.companyId}`);
      return {
        success: true,
        message: `Connected to Gusto: ${d.name || d.trade_name || "Company found"}.`,
      };
    } catch (e) {
      return {
        success: false,
        message: `Gusto connection failed: ${e.message}`,
      };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.accessToken || !this.credentials?.companyId) {
      return {
        error: "Gusto is not configured. Please add your access token and company ID.",
      };
    }
    const cid = this.credentials.companyId;
    try {
      switch (toolName) {
        case "list_employees": {
          const d = await this._apiRequest("GET", `/companies/${cid}/employees`);
          const employees = (Array.isArray(d) ? d : []).map((e) => ({
            id: e.id,
            uuid: e.uuid,
            name: `${e.first_name} ${e.last_name}`,
            email: e.email,
            department: e.department,
            type: e.type,
            active: e.terminated_at === null,
          }));
          return { success: true, employees, total: employees.length };
        }
        case "get_employee": {
          const d = await this._apiRequest("GET", `/employees/${args.employee_id}`);
          return {
            success: true,
            employee: {
              id: d.id,
              uuid: d.uuid,
              name: `${d.first_name} ${d.last_name}`,
              email: d.email,
              phone: d.phone,
              ssn: d.ssn ? "***masked***" : null,
              department: d.department,
              jobs: d.jobs?.length,
            },
          };
        }
        case "list_departments": {
          const d = await this._apiRequest("GET", `/companies/${cid}/departments`);
          return {
            success: true,
            departments: (Array.isArray(d) ? d : []).map((dep) => ({
              uuid: dep.uuid,
              title: dep.title,
              employees: (dep.employees || []).length,
            })),
          };
        }
        case "list_pay_periods": {
          const d = await this._apiRequest("GET", `/companies/${cid}/pay_periods`);
          return {
            success: true,
            pay_periods: (Array.isArray(d) ? d : []).slice(0, 12).map((pp) => ({
              start_date: pp.start_date,
              end_date: pp.end_date,
              pay_schedule_uuid: pp.pay_schedule_uuid,
              eligible_employees: (pp.eligible_employees || []).length,
            })),
          };
        }
        case "get_payroll": {
          const d = await this._apiRequest("GET", `/companies/${cid}/payrolls/${args.payroll_id}`);
          return {
            success: true,
            payroll: {
              id: d.payroll_deadline,
              start_date: d.period?.start_date,
              end_date: d.period?.end_date,
              totals: d.totals,
              employee_compensations: (d.employee_compensations || []).length,
            },
          };
        }
        case "list_time_off_requests": {
          const d = await this._apiRequest("GET", `/companies/${cid}/time_off_requests`);
          return {
            success: true,
            requests: (Array.isArray(d) ? d : []).map((r) => ({
              id: r.id,
              employee_uuid: r.employee_uuid,
              status: r.status,
              request_type: r.request_type,
              start_date: r.start_date,
              end_date: r.end_date,
            })),
          };
        }
        case "get_company": {
          const d = await this._apiRequest("GET", `/companies/${cid}`);
          return {
            success: true,
            company: {
              id: d.id,
              uuid: d.uuid,
              name: d.name,
              trade_name: d.trade_name,
              ein: d.ein ? "***masked***" : null,
              entity_type: d.entity_type,
              number_employees: d.number_employees,
            },
          };
        }
        case "list_jobs": {
          const d = await this._apiRequest("GET", `/employees/${args.employee_id}/jobs`);
          return {
            success: true,
            jobs: (Array.isArray(d) ? d : []).map((j) => ({
              id: j.id,
              uuid: j.uuid,
              title: j.title,
              primary: j.primary,
              rate: j.rate,
              payment_unit: j.payment_unit,
              hire_date: j.hire_date,
            })),
          };
        }
        default:
          return { error: `Unknown Gusto tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Gusto error: ${e.message}` };
    }
  }
}

module.exports = GustoConnector;
