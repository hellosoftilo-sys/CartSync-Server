-- CreateEnum
CREATE TYPE "AiProvider" AS ENUM ('GEMINI', 'OPENAI', 'NONE');

-- CreateEnum
CREATE TYPE "AiStudioStyle" AS ENUM ('CLEAN_STUDIO_WHITE', 'WARM_MINIMAL_BOUTIQUE', 'SOFT_GRAY_EDITORIAL');

-- CreateEnum
CREATE TYPE "LogoPosition" AS ENUM ('TOP_LEFT', 'TOP_RIGHT', 'BOTTOM_RIGHT');

-- CreateTable
CREATE TABLE "store_settings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "store_name" TEXT,
    "store_logo_url" TEXT,
    "ai_provider" "AiProvider" NOT NULL DEFAULT 'NONE',
    "ai_api_key" TEXT,
    "ai_api_key_last4" TEXT,
    "ai_default_style" "AiStudioStyle" NOT NULL DEFAULT 'CLEAN_STUDIO_WHITE',
    "auto_brand_logo_overlay" BOOLEAN NOT NULL DEFAULT true,
    "logo_position" "LogoPosition" NOT NULL DEFAULT 'BOTTOM_RIGHT',
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "store_settings_pkey" PRIMARY KEY ("id")
);
