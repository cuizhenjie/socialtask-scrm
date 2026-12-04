import Comments from "@/components/sections/Comments";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string|string[]|undefined>> }) {
  const query = await searchParams;
  const value = (key: string) => typeof query[key] === "string" ? query[key] : "";
  return <Comments workId={value("workId")} customerId={value("customerId")} commentId={value("commentId")}/>;
}
