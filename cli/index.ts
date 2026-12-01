#!/usr/bin/env node
import { Command } from "commander";
import { loadEnvConfig } from "@next/env";
import { startChat } from "./chat";
import { ingest } from "../memory/ingest";
import { log } from "../utils/logger";
import { generateWeeklyReport } from "../jobs/weekly_report";
import fs from "fs";
import path from "path";
// Load environment variables from .env* files

// Load environment variables from .env* files
loadEnvConfig(process.cwd());

const program = new Command();

program.name("digital-me").description("CLI for Digital Me").version("0.1.0");

program
  .command("chat")
  .description("Start a chat session with Digital Me")
  .option("-u, --url <url>", "API URL to connect to")
  .option(
    "-m, --mode <mode>",
    "Context mode: recruiter, social, or default (auto-detect if omitted)",
  )
  .action((options) => {
    const apiUrl =
      options.url ||
      process.env.DIGITAL_ME_API_URL ||
      "http://localhost:7001/api/chat";
    startChat(apiUrl, options.mode);
  });

program
  .command("sync")
  .alias("ingest")
  .description("Incrementally sync and embed new/changed data from all sources")
  .option("--prune-dry", "full sync, then list chunks no longer produced (no deletes)")
  .option("--prune", "full sync, then delete chunks no longer produced")
  .action(async (opts: { pruneDry?: boolean; prune?: boolean }) => {
    try {
      await ingest({
        prune: opts.prune ? "apply" : opts.pruneDry ? "dry" : undefined,
      });
    } catch (error) {
      log.error(
        "Ingestion failed",
        error instanceof Error ? error.message : "Unknown error",
      );
      process.exit(1);
    }
  });

program
  .command("report")
  .description("Generate your automated weekly report")
  .action(async () => {
    try {
      const report = await generateWeeklyReport();
      log.info("Report generation successful.\n");
      console.log(report);
    } catch (error) {
      log.error(
        "Report generation failed",
        error instanceof Error ? error.message : "Unknown error",
      );
      process.exit(1);
    }
  });

program
  .command("report:list")
  .description("List previously generated reports")
  .action(() => {
    const reportsDir = path.join(process.cwd(), "data", "reports");
    if (!fs.existsSync(reportsDir)) {
      log.info("No reports have been generated yet.");
      return;
    }
    const files = fs
      .readdirSync(reportsDir)
      .filter((f: string) => f.endsWith(".md"))
      .sort()
      .reverse();
    if (files.length === 0) {
      log.info("No reports have been generated yet.");
      return;
    }
    log.info("Available reports:");
    files.forEach((f: string) => console.log(`- ${f.replace(".md", "")}`));
  });

program.parseAsync(process.argv);
