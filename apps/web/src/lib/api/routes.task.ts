import { createCustomerDispatch, previewCustomerDispatch } from "./handlers/customer-dispatch";
import { syncCustomerTicketDelivery } from "./handlers/customer-delivery";
import { redispatchCustomerTicket } from "./handlers/customer-delivery-stop";
import type { Route } from "./dispatch";
import {
  cancelTask,
  createBatch,
  createTicket,
  createTicketBatch,
  deleteTask,
  getTask,
  listBatches,
  listMyTasks,
  listTasks,
  listTicketTemplates,
  publishTicketTemplate,
  reviewTask,
  submitTask,
  transferTask,
} from "./handlers/task";

/** /api/v1 下的任务、发布批次、服务工单与工单模板路由。 */
export const routes: Route[] = [
  { method: "GET", path: "publish-batches", handler: listBatches },
  { method: "POST", path: "publish-batches", handler: createBatch },
  { method: "GET", path: "tasks", handler: listTasks },
  { method: "GET", path: "me/tasks", handler: listMyTasks },
  { method: "POST", path: "tickets", handler: createTicket },
  { method: "POST", path: "tickets/customer-dispatch/preview", handler: previewCustomerDispatch },
  { method: "POST", path: "tickets/customer-dispatch", handler: createCustomerDispatch },
  { method: "POST", path: "tasks/:id/customer-delivery/sync", handler: syncCustomerTicketDelivery },
  { method: "POST", path: "tasks/:id/customer-delivery/redispatch", handler: redispatchCustomerTicket },
  { method: "POST", path: "tickets/batch", handler: createTicketBatch },
  { method: "GET", path: "tasks/:id", handler: getTask },
  { method: "DELETE", path: "tasks/:id", handler: deleteTask },
  { method: "POST", path: "tasks/:id/submissions", handler: submitTask },
  { method: "POST", path: "tasks/:id/review", handler: reviewTask },
  { method: "POST", path: "tasks/:id/transfer", handler: transferTask },
  { method: "POST", path: "tasks/:id/cancel", handler: cancelTask },
  { method: "GET", path: "ticket-templates", handler: listTicketTemplates },
  { method: "POST", path: "ticket-templates", handler: publishTicketTemplate },
];
