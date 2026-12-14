import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import sharp from 'sharp';
import { appConfig } from '../../../config/app.config.js';
import type { UploadedMediaFile } from '../../../core/modules/media/interfaces/storage-provider.interface.js';
import { MediaService } from '../../../core/modules/media/media.service.js';
import { AiProvider, AiStudioStyle, LogoPosition } from '@prisma/client';
import { SettingsService } from '../settings/settings.service.js';
import type { AiEnhanceImageDto } from './dto/ai-enhance-image.dto.js';

export const GARMENT_PRESERVATION_PROMPT =
  'Keep the clothing item, fabric texture, colors, patterns, buttons, and silhouette 100% identical to the input image. Replace only the cluttered background with a clean, professional e-commerce studio backdrop and balanced softbox lighting.';

const STYLE_PROMPT_SUFFIX: Record<AiStudioStyle, string> = {
  [AiStudioStyle.CLEAN_STUDIO_WHITE]:
    ' Backdrop style: pure clean white seamless e-commerce studio backdrop (#FFFFFF) with soft natural floor shadow.',
  [AiStudioStyle.WARM_MINIMAL_BOUTIQUE]:
    ' Backdrop style: warm minimal boutique studio backdrop in soft cream and beige plaster tones with warm diffused natural light.',
  [AiStudioStyle.SOFT_GRAY_EDITORIAL]:
    ' Backdrop style: soft neutral cool-gray editorial studio backdrop with crisp studio key light and subtle depth.',
};

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

const GEMINI_IMAGE_ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image:generateContent';
const OPENAI_IMAGE_EDIT_ENDPOINT = 'https://api.openai.com/v1/images/edits';

interface LoadedImage {
  buffer: Buffer;
  mimeType: string;
}

@Injectable()
export class AiPhotoEnhancerService {
  private readonly logger = new Logger(AiPhotoEnhancerService.name);

  constructor(
    private readonly settingsService: SettingsService,
    private readonly mediaService: MediaService,
    @Inject(appConfig.KEY)
    private readonly config: ConfigType<typeof appConfig>,
  ) {}

  buildPrompt(style: AiStudioStyle): string {
    return `${GARMENT_PRESERVATION_PROMPT}${STYLE_PROMPT_SUFFIX[style]}`;
  }

  async enhanceProductImage(
    file: UploadedMediaFile | undefined,
    dto: AiEnhanceImageDto,
  ): Promise<{ enhancedUrl: string }> {
    if (!file && !dto.imageUrl?.trim()) {
      throw new BadRequestException(
        'Either an image file or imageUrl is required',
      );
    }

    const settings = await this.settingsService.getResolvedAiSettings();
    if (settings.aiProvider === AiProvider.NONE || !settings.aiApiKey) {
      throw new BadRequestException(
        'Configure your AI API Key in System & Settings first',
      );
    }

    const inputImage = file
      ? this.validateUploadedImage(file)
      : await this.loadImageFromUrl(dto.imageUrl!.trim());

    const style = dto.stylePreset ?? settings.aiDefaultStyle;
    const prompt = this.buildPrompt(style);

    let enhancedBuffer: Buffer;
    if (settings.aiProvider === AiProvider.GEMINI) {
      enhancedBuffer = await this.enhanceWithGemini(
        inputImage.buffer,
        inputImage.mimeType,
        prompt,
        settings.aiApiKey,
      );
    } else if (settings.aiProvider === AiProvider.OPENAI) {
      enhancedBuffer = await this.enhanceWithOpenAi(
        inputImage.buffer,
        inputImage.mimeType,
        prompt,
        settings.aiApiKey,
      );
    } else {
      throw new BadRequestException(
        'Configure your AI API Key in System & Settings first',
      );
    }

    const shouldApplyLogo = dto.applyLogo ?? settings.autoBrandLogoOverlay;
    if (shouldApplyLogo && settings.storeLogoUrl) {
      const logoPosition = dto.logoPosition ?? settings.logoPosition;
      enhancedBuffer = await this.applyBrandLogoOverlay(
        enhancedBuffer,
        settings.storeLogoUrl,
        logoPosition,
      );
    }

    const uploadResult = await this.mediaService.upload(
      {
        buffer: enhancedBuffer,
        originalname: 'enhanced-garment.png',
        mimetype: 'image/png',
        size: enhancedBuffer.length,
      },
      {
        folder: 'products/ai-enhanced',
        allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
      },
    );

    return { enhancedUrl: uploadResult.url };
  }

  private validateUploadedImage(file: UploadedMediaFile): LoadedImage {
    if (!file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('Uploaded image file is empty');
    }

    if (file.size > this.config.storage.maxFileSizeBytes) {
      const maxMb = Number(
        (this.config.storage.maxFileSizeBytes / (1024 * 1024)).toFixed(2),
      );
      throw new BadRequestException(
        `Image exceeds maximum allowed size of ${maxMb} MB`,
      );
    }

    if (!ALLOWED_IMAGE_MIME_TYPES.has(file.mimetype)) {
      throw new BadRequestException(
        `Unsupported image type "${file.mimetype}". Allowed types: image/jpeg, image/png, image/webp`,
      );
    }

    return { buffer: file.buffer, mimeType: file.mimetype };
  }

  private async loadImageFromUrl(imageUrl: string): Promise<LoadedImage> {
    const localPrefix = `/${this.config.storage.local.uploadDir
      .replace(/^[/\\]+|[/\\]+$/g, '')
      .replace(/\\/g, '/')}/`;
    const appUrlPrefix = `${this.config.storage.local.appUrl}${localPrefix}`;

    let relativeLocalPath: string | null = null;
    if (imageUrl.startsWith(localPrefix)) {
      relativeLocalPath = imageUrl.slice(localPrefix.length);
    } else if (imageUrl.startsWith(appUrlPrefix)) {
      relativeLocalPath = imageUrl.slice(appUrlPrefix.length);
    }

    if (relativeLocalPath !== null) {
      const baseDir = path.resolve(
        process.cwd(),
        this.config.storage.local.uploadDir,
      );
      const resolvedPath = path.resolve(baseDir, relativeLocalPath);
      if (
        resolvedPath !== baseDir &&
        !resolvedPath.startsWith(`${baseDir}${path.sep}`)
      ) {
        throw new BadRequestException('Invalid local image path');
      }
      const buffer = await readFile(resolvedPath);
      const mimeType = this.inferMimeTypeFromPath(resolvedPath);
      return { buffer, mimeType };
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(imageUrl);
    } catch {
      throw new BadRequestException('Invalid imageUrl provided');
    }

    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new BadRequestException('imageUrl must use http or https protocol');
    }

    const response = await fetch(parsedUrl.toString());
    if (!response.ok) {
      throw new BadRequestException(
        `Failed to fetch image from URL (status ${response.status})`,
      );
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const contentType =
      response.headers.get('content-type')?.split(';')[0]?.trim() ?? '';
    const mimeType = ALLOWED_IMAGE_MIME_TYPES.has(contentType)
      ? contentType
      : this.inferMimeTypeFromPath(parsedUrl.pathname);

    return { buffer, mimeType };
  }

  private inferMimeTypeFromPath(filePath: string): string {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.png') return 'image/png';
    if (ext === '.webp') return 'image/webp';
    return 'image/jpeg';
  }

  private async enhanceWithGemini(
    imageBuffer: Buffer,
    mimeType: string,
    prompt: string,
    apiKey: string,
  ): Promise<Buffer> {
    const response = await fetch(GEMINI_IMAGE_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: prompt },
              {
                inlineData: {
                  mimeType,
                  data: imageBuffer.toString('base64'),
                },
              },
            ],
          },
        ],
        generationConfig: {
          responseModalities: ['IMAGE'],
        },
      }),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      this.logger.error(
        `Gemini image enhancement failed (${response.status}): ${errorText}`,
      );
      throw new BadGatewayException(
        `Gemini image enhancement failed with status ${response.status}`,
      );
    }

    const payload = (await response.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{
            inlineData?: { data?: string; mimeType?: string };
            inline_data?: { data?: string; mime_type?: string };
          }>;
        };
      }>;
    };

    const parts = payload.candidates?.[0]?.content?.parts ?? [];
    for (const part of parts) {
      const b64 = part.inlineData?.data ?? part.inline_data?.data;
      if (b64) {
        return Buffer.from(b64, 'base64');
      }
    }

    throw new BadGatewayException(
      'Gemini did not return an enhanced image in the response',
    );
  }

  private async enhanceWithOpenAi(
    imageBuffer: Buffer,
    mimeType: string,
    prompt: string,
    apiKey: string,
  ): Promise<Buffer> {
    const ext =
      mimeType === 'image/png'
        ? 'png'
        : mimeType === 'image/webp'
          ? 'webp'
          : 'jpg';
    const formData = new FormData();
    formData.append('model', 'gpt-image-1');
    formData.append('prompt', prompt);
    formData.append('size', '1024x1024');
    formData.append(
      'image',
      new Blob([new Uint8Array(imageBuffer)], { type: mimeType }),
      `garment.${ext}`,
    );

    const response = await fetch(OPENAI_IMAGE_EDIT_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: formData,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      this.logger.error(
        `OpenAI image edit failed (${response.status}): ${errorText}`,
      );
      throw new BadGatewayException(
        `OpenAI image enhancement failed with status ${response.status}`,
      );
    }

    const payload = (await response.json()) as {
      data?: Array<{ b64_json?: string; url?: string }>;
    };

    const first = payload.data?.[0];
    if (first?.b64_json) {
      return Buffer.from(first.b64_json, 'base64');
    }

    if (first?.url) {
      const imageResponse = await fetch(first.url);
      if (!imageResponse.ok) {
        throw new BadGatewayException(
          'Failed to download enhanced image from OpenAI URL',
        );
      }
      return Buffer.from(await imageResponse.arrayBuffer());
    }

    throw new BadGatewayException(
      'OpenAI did not return an enhanced image in the response',
    );
  }

  async applyBrandLogoOverlay(
    baseImageBuffer: Buffer,
    logoUrl: string,
    position: LogoPosition,
  ): Promise<Buffer> {
    let logoImage: LoadedImage;
    try {
      logoImage = await this.loadImageFromUrl(logoUrl);
    } catch (error) {
      this.logger.warn(
        `Skipping brand logo overlay because logo could not be loaded: ${(error as Error).message}`,
      );
      return baseImageBuffer;
    }

    const baseImage = sharp(baseImageBuffer);
    const baseMeta = await baseImage.metadata();
    const baseWidth = baseMeta.width ?? 1024;
    const baseHeight = baseMeta.height ?? 1024;

    const maxLogoWidth = Math.min(
      220,
      Math.max(48, Math.round(baseWidth * 0.16)),
    );
    const maxLogoHeight = Math.min(
      120,
      Math.max(32, Math.round(baseHeight * 0.12)),
    );

    const opacityAlpha = Math.round(255 * 0.85);
    const { data: logoPngBuffer, info: logoInfo } = await sharp(
      logoImage.buffer,
    )
      .resize({
        width: maxLogoWidth,
        height: maxLogoHeight,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .ensureAlpha()
      .composite([
        {
          input: Buffer.from([255, 255, 255, opacityAlpha]),
          raw: { width: 1, height: 1, channels: 4 },
          tile: true,
          blend: 'dest-in',
        },
      ])
      .png()
      .toBuffer({ resolveWithObject: true });

    const padding = Math.max(16, Math.round(baseWidth * 0.03));

    let left = padding;
    let top = padding;

    if (position === LogoPosition.TOP_RIGHT) {
      left = Math.max(0, baseWidth - logoInfo.width - padding);
      top = padding;
    } else if (position === LogoPosition.BOTTOM_RIGHT) {
      left = Math.max(0, baseWidth - logoInfo.width - padding);
      top = Math.max(0, baseHeight - logoInfo.height - padding);
    }

    return baseImage
      .composite([
        {
          input: logoPngBuffer,
          left,
          top,
        },
      ])
      .png()
      .toBuffer();
  }
}
