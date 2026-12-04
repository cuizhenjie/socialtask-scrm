import type { Route } from "./dispatch";
import { addComment, createOfficialCommentTaskRoute, workComments } from "./handlers/work";
import { confirmCommentCustomer, findCommentCustomers, importArchivePage, publishClaims, reviewPublishClaim, searchArchive } from "./handlers/governance";

export const routes: Route[] = [
  { method: "GET", path: "works", handler: (ctx) => searchArchive(ctx, "works") },
  { method: "GET", path: "comments", handler: (ctx) => searchArchive(ctx, "comments") },
  { method: "POST", path: "governance/import", handler: importArchivePage },
  { method: "GET", path: "comments/:id/customers", handler: findCommentCustomers },
  { method: "POST", path: "comments/:id/customer", handler: confirmCommentCustomer },
  { method: "GET", path: "works/:id/publish-claims", handler: publishClaims },
  { method: "POST", path: "works/:id/publish-claims/:claim/review", handler: reviewPublishClaim },
  { method: "GET", path: "works/:id/comments", handler: (ctx) => workComments(ctx) },
  { method: "POST", path: "works/:id/comments", handler: (ctx) => addComment(ctx) },
  { method: "POST", path: "works/:id/comment-tasks", handler: (ctx) => createOfficialCommentTaskRoute(ctx) },
];
