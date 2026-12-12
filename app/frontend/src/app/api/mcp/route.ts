import { handleMcp } from "@/lib/mcp";

export const dynamic = "force-dynamic";

export async function GET(req: Request) { return handleMcp(req); }
export async function POST(req: Request) { return handleMcp(req); }
export async function DELETE(req: Request) { return handleMcp(req); }