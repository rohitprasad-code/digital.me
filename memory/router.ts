import { parseDateRange, type DateRange } from "./date_range";
import fs from "fs";
import path from "path";
import { getLLMProvider } from "@/model/providers/provider";
import { ContextMode } from "@/model/prompts/core";
import { MemoryCategory } from "./vector_store/types";

export enum MemoryType {
  DYNAMIC = "DYNAMIC_MEMORY", // Strava, Health, etc.
  STATIC = "STATIC_MEMORY", // Resume, Projects, etc.
  CONVERSATIONAL = "CONVERSATIONAL_MEMORY", // Chat history
}

export function getCategoryForMemoryType(type: MemoryType): MemoryCategory {
  switch (type) {
    case MemoryType.DYNAMIC:
      return "dynamic";
    case MemoryType.CONVERSATIONAL:
      return "conversational";
    case MemoryType.STATIC:
    default:
      return "static";
  }
}

/**
 * Few-shot examples for the LLM classifiers: 2 per class, varied in length,
 * and chosen to cover the traps the keyword rules fall into (a greeting
 * followed by a real question, "running" that isn't exercise, the live state
 * of my computer). None of them is in eval/router_cases.json, so the eval
 * still measures generalisation rather than memory.
 */
export const MEMORY_EXAMPLES: [string, string][] = [
  ["Hello! What did you study at university?", "STATIC_MEMORY"],
  ["Have you built anything that runs on a GPU?", "STATIC_MEMORY"],
  ["Did you go cycling this morning?", "DYNAMIC_MEMORY"],
  ["Is your laptop in a meeting right now, or are you free?", "DYNAMIC_MEMORY"],
  ["Good morning!", "CONVERSATIONAL_MEMORY"],
  ["Can you expand on your last answer?", "CONVERSATIONAL_MEMORY"],
];

export const PERSONA_EXAMPLES: [string, string][] = [
  ["What was your biggest impact in your current role?", "RECRUITER"],
  ["Hi, I'm hiring for an ML team. Do you know PyTorch?", "RECRUITER"],
  ["Been on any good runs lately?", "SOCIAL"],
  ["What kind of music do you listen to?", "SOCIAL"],
  ["What's your website?", "DEFAULT"],
  ["Tell me about one of your side projects.", "DEFAULT"],
];

const formatExamples = (examples: [string, string][]) =>
  examples.length === 0
    ? ""
    : `Examples:\n${examples.map(([input, label]) => `Input: "${input}"\nOutput: ${label}`).join("\n\n")}\n`;

export class MemoryRouter {
  private useLLM: boolean;
  private config: {
    conversationalKeywords: string[];
    dynamicKeywords: string[];
    recruiterKeywords: string[];
    socialKeywords: string[];
    mcpToolTriggers?: Record<string, string[]>;
  };

  constructor(useLLM: boolean = false) {
    this.useLLM = useLLM;
    this.config = this.loadConfig();
  }

  private loadConfig() {
    const defaultKeywords = {
      conversationalKeywords: [
        "hi",
        "hello",
        "hey",
        "how are you",
        "good morning",
        "good evening",
        "thanks",
        "thank you",
      ],
      dynamicKeywords: [
        "run",
        "running",
        "ran",
        "swim",
        "swimming",
        "swam",
        "bike",
        "biking",
        "cycled",
        "activity",
        "workout",
        "heart rate",
        "pace",
        "calories",
        "strava",
        "health",
        "mac",
        "macbook",
        "computer",
        "presence",
        "doing",
        "active app",
        "active application",
        "workstation",
      ],
      recruiterKeywords: [
        "hire",
        "hiring",
        "resume",
        "cv",
        "experience",
        "salary",
        "job",
        "interview",
        "portfolio",
        "skills",
        "work history",
        "position",
        "technical",
        "tech stack",
        "qualifications",
        "candidate",
        "role",
        "company",
        "years of experience",
      ],
      socialKeywords: [
        "hobby",
        "hobbies",
        "fun",
        "weekend",
        "travel",
        "trip",
        "personal",
        "friend",
        "life",
        "interests",
        "free time",
        "hang out",
        "favorite",
        "movie",
        "music",
        "book",
        "food",
        "vibe",
        "chill",
        "what do you do for fun",
      ],
      mcpToolTriggers: {
        strava: ["run", "running", "ran", "swim", "swimming", "swam", "bike", "biking", "cycled", "activity", "workout", "heart rate", "pace", "calories", "strava", "health", "physical", "exercise"],
        github: ["github", "repo", "code", "commit", "project", "developer", "repository", "coding", "programming"],
        presence: ["presence", "doing", "active", "app", "workstation", "computer", "mac", "macbook", "work", "focus"],
        "web-search": ["search", "google", "web", "find", "who is", "weather", "latest", "news", "current", "recent", "info", "lookup"],
        "smart-home": ["smart", "home", "device", "light", "switch", "plug", "bulb", "network", "scan", "iot"]
      }
    };

    try {
      const configPath = path.resolve(process.cwd(), "public/codes/router_config.json");
      if (fs.existsSync(configPath)) {
        return JSON.parse(fs.readFileSync(configPath, "utf-8"));
      }
    } catch (e) {
      console.warn("Failed to load router config, using defaults", e);
    }
    return defaultKeywords;
  }

  isToolRelevant(toolName: string, query: string): boolean {
    const lowerQuery = query.toLowerCase();
    const triggers = this.config.mcpToolTriggers || {};
    
    // Check if the toolName matches any trigger key (e.g. "strava", "github", "presence")
    for (const [key, keywords] of Object.entries(triggers)) {
      if (toolName.toLowerCase().includes(key)) {
        return keywords.some((kw) => 
          new RegExp(`\\b${kw}\\b`, "i").test(lowerQuery) || lowerQuery.includes(kw)
        );
      }
    }
    
    // Default to true if no trigger config matches the tool prefix (so other tools aren't blocked)
    return true;
  }

  // ---------- Memory routing (which store to search) ----------

  async route(query: string): Promise<MemoryType> {
    if (this.useLLM) {
      return this.routeWithLLM(query);
    } else {
      return this.routeWithKeywords(query);
    }
  }

  private async routeWithKeywords(query: string): Promise<MemoryType> {
    const lowerQuery = query.toLowerCase().trim();

    if (
      this.config.conversationalKeywords.some(
        (k) => new RegExp(`\\b${k}\\b`, "i").test(query) || lowerQuery.startsWith(k)
      )
    ) {
      return MemoryType.CONVERSATIONAL;
    }

    if (this.config.dynamicKeywords.some((k) => new RegExp(`\\b${k}\\b`, "i").test(query))) {
      return MemoryType.DYNAMIC;
    }

    // "What did you do on 15 August 2026?" names no activity, but a specific
    // day or month plus "what did you do" is a question about the activity log.
    if (parseDateRange(query) && /\b(what|anything)\b.*\b(did|do|done)\b|\bwhere were you\b/i.test(query)) {
      return MemoryType.DYNAMIC;
    }

    // Default to Static memory (Resume, Projects, Knowledge)
    return MemoryType.STATIC;
  }

  private async routeWithLLM(query: string): Promise<MemoryType> {
    const prompt = `
    You are a router. Classify the user's intent into one of three categories:
    1. DYNAMIC_MEMORY: Questions about recent physical activities, Strava, health metrics, workouts.
    2. CONVERSATIONAL_MEMORY: Greetings, small talk, referencing previous immediate context in current chat.
    3. STATIC_MEMORY: Questions about professional background, skills, projects, resume, technical knowledge, opinions, or general facts about the user.

    ${formatExamples(MEMORY_EXAMPLES)}
    Input: "${query}"

    Return ONLY the category name (DYNAMIC_MEMORY, CONVERSATIONAL_MEMORY, or STATIC_MEMORY). Do not add any explanation.
    `;

    try {
      const provider = getLLMProvider();
      const response = await provider.chat([{ role: "user", content: prompt }]);

      const content = response.content.trim().toUpperCase();
      if (content.includes("DYNAMIC_MEMORY")) return MemoryType.DYNAMIC;
      if (content.includes("CONVERSATIONAL_MEMORY"))
        return MemoryType.CONVERSATIONAL;
      if (content.includes("STATIC_MEMORY")) return MemoryType.STATIC;

      // Fallback
      return MemoryType.STATIC;
    } catch (error) {
      console.error("Router LLM failed, falling back to keywords", error);
      return this.routeWithKeywords(query);
    }
  }

  /** The time window the question is about, if it names one. */
  dateRange(query: string, now?: Date): DateRange | null {
    return parseDateRange(query, now);
  }

  // ---------- Intent detection (which personality to use) ----------

  async detectIntent(query: string): Promise<ContextMode> {
    if (this.useLLM) {
      return this.detectIntentWithLLM(query);
    } else {
      return this.detectIntentWithKeywords(query);
    }
  }

  private detectIntentWithKeywords(query: string): ContextMode {
    if (this.config.recruiterKeywords.some((k) => new RegExp(`\\b${k}\\b`, "i").test(query))) {
      return "recruiter";
    }
    if (this.config.socialKeywords.some((k) => new RegExp(`\\b${k}\\b`, "i").test(query))) {
      return "social";
    }

    return "default";
  }

  private async detectIntentWithLLM(query: string): Promise<ContextMode> {
    const prompt = `
    You are a classifier. Based on the user's message, determine who is likely asking:
    1. RECRUITER: The message sounds like a recruiter, hiring manager, or someone evaluating professional fit (e.g. skills, experience, projects, tech stack).
    2. SOCIAL: The message sounds like a friend or someone curious about personal life (e.g. hobbies, travel, interests, lifestyle).
    3. DEFAULT: The message is neutral or unclear.

    ${formatExamples(PERSONA_EXAMPLES)}
    Input: "${query}"

    Return ONLY one word: RECRUITER, SOCIAL, or DEFAULT.
    `;

    try {
      const provider = getLLMProvider();
      const response = await provider.chat([{ role: "user", content: prompt }]);

      const content = response.content.trim().toUpperCase();
      if (content.includes("RECRUITER")) return "recruiter";
      if (content.includes("SOCIAL")) return "social";
      return "default";
    } catch (error) {
      console.error(
        "Intent detection LLM failed, falling back to keywords",
        error,
      );
      return this.detectIntentWithKeywords(query);
    }
  }
}
