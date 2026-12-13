import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AiProvider,
  AiStudioStyle,
  LogoPosition,
} from '../../../generated/prisma/client.js';
import {
  AiPhotoEnhancerService,
  GARMENT_PRESERVATION_PROMPT,
} from './ai-photo-enhancer.service.js';

describe('AiPhotoEnhancerService', () => {
  let service: AiPhotoEnhancerService;
  let settingsServiceMock: {
    getResolvedAiSettings: ReturnType<typeof vi.fn>;
  };
  let mediaServiceMock: {
    upload: ReturnType<typeof vi.fn>;
  };

  const mockConfig = {
    storage: {
      maxFileSizeBytes: 10 * 1024 * 1024,
      local: {
        uploadDir: 'uploads',
        appUrl: 'http://localhost:3000',
      },
    },
  } as any;

  let sampleImageBuffer: Buffer;
  let sampleLogoBuffer: Buffer;

  beforeEach(async () => {
    settingsServiceMock = {
      getResolvedAiSettings: vi.fn(),
    };
    mediaServiceMock = {
      upload: vi.fn().mockResolvedValue({
        url: 'http://localhost:3000/uploads/products/ai-enhanced/enhanced.png',
        key: 'products/ai-enhanced/enhanced.png',
      }),
    };

    service = new AiPhotoEnhancerService(
      settingsServiceMock as any,
      mediaServiceMock as any,
      mockConfig,
    );

    sampleImageBuffer = await sharp({
      create: {
        width: 200,
        height: 200,
        channels: 3,
        background: { r: 240, g: 240, b: 240 },
      },
    })
      .png()
      .toBuffer();

    sampleLogoBuffer = await sharp({
      create: {
        width: 40,
        height: 20,
        channels: 4,
        background: { r: 20, g: 20, b: 20, alpha: 1 },
      },
    })
      .png()
      .toBuffer();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('throws BadRequestException when neither file nor imageUrl is provided', async () => {
    await expect(service.enhanceProductImage(undefined, {})).rejects.toThrow(
      new BadRequestException('Either an image file or imageUrl is required'),
    );
  });

  it('throws BadRequestException when AI API key or provider is not configured', async () => {
    settingsServiceMock.getResolvedAiSettings.mockResolvedValue({
      aiProvider: AiProvider.NONE,
      aiApiKey: null,
      aiDefaultStyle: AiStudioStyle.CLEAN_STUDIO_WHITE,
      autoBrandLogoOverlay: true,
      logoPosition: LogoPosition.BOTTOM_RIGHT,
      storeLogoUrl: null,
    });

    await expect(
      service.enhanceProductImage(
        {
          buffer: sampleImageBuffer,
          originalname: 'shirt.png',
          mimetype: 'image/png',
          size: sampleImageBuffer.length,
        },
        {},
      ),
    ).rejects.toThrow(
      new BadRequestException(
        'Configure your AI API Key in System & Settings first',
      ),
    );
  });

  it('enhances image with Gemini and composites store logo with sharp', async () => {
    settingsServiceMock.getResolvedAiSettings.mockResolvedValue({
      aiProvider: AiProvider.GEMINI,
      aiApiKey: 'AIzaGeminiSecret1234',
      aiDefaultStyle: AiStudioStyle.CLEAN_STUDIO_WHITE,
      autoBrandLogoOverlay: true,
      logoPosition: LogoPosition.BOTTOM_RIGHT,
      storeLogoUrl: 'https://cdn.example.com/brand-logo.png',
    });

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      inlineData: {
                        mimeType: 'image/png',
                        data: sampleImageBuffer.toString('base64'),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array(sampleLogoBuffer), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        }),
      );

    const result = await service.enhanceProductImage(
      {
        buffer: sampleImageBuffer,
        originalname: 'shirt.png',
        mimetype: 'image/png',
        size: sampleImageBuffer.length,
      },
      {
        stylePreset: AiStudioStyle.WARM_MINIMAL_BOUTIQUE,
        applyLogo: true,
      },
    );

    expect(result).toEqual({
      enhancedUrl:
        'http://localhost:3000/uploads/products/ai-enhanced/enhanced.png',
    });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const [geminiUrl, geminiInit] = fetchSpy.mock.calls[0];
    expect(String(geminiUrl)).toContain('generativelanguage.googleapis.com');
    const geminiHeaders = geminiInit?.headers as
      | Record<string, string>
      | undefined;
    expect(geminiHeaders?.['x-goog-api-key']).toBe('AIzaGeminiSecret1234');
    const sentBody = JSON.parse(String(geminiInit?.body));
    expect(sentBody.contents[0].parts[0].text).toContain(
      GARMENT_PRESERVATION_PROMPT,
    );

    expect(mediaServiceMock.upload).toHaveBeenCalledTimes(1);
    const uploadedFile = mediaServiceMock.upload.mock.calls[0][0];
    const uploadedMeta = await sharp(uploadedFile.buffer).metadata();
    expect(uploadedMeta.width).toBe(200);
    expect(uploadedMeta.height).toBe(200);
    expect(uploadedMeta.format).toBe('png');
  });

  it('enhances image with OpenAI from imageUrl and skips logo when applyLogo is false', async () => {
    settingsServiceMock.getResolvedAiSettings.mockResolvedValue({
      aiProvider: AiProvider.OPENAI,
      aiApiKey: 'sk-openai-test-5678',
      aiDefaultStyle: AiStudioStyle.SOFT_GRAY_EDITORIAL,
      autoBrandLogoOverlay: true,
      logoPosition: LogoPosition.TOP_LEFT,
      storeLogoUrl: 'https://cdn.example.com/brand-logo.png',
    });

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(new Uint8Array(sampleImageBuffer), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ b64_json: sampleImageBuffer.toString('base64') }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    const result = await service.enhanceProductImage(undefined, {
      imageUrl: 'https://cdn.example.com/raw-jacket.png',
      applyLogo: false,
    });

    expect(result).toEqual({
      enhancedUrl:
        'http://localhost:3000/uploads/products/ai-enhanced/enhanced.png',
    });

    // Only 2 fetch calls: download raw image + OpenAI edit (no logo fetch)
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const [openAiUrl, openAiInit] = fetchSpy.mock.calls[1];
    expect(String(openAiUrl)).toBe('https://api.openai.com/v1/images/edits');
    const openAiHeaders = openAiInit?.headers as
      | Record<string, string>
      | undefined;
    expect(openAiHeaders?.Authorization).toBe('Bearer sk-openai-test-5678');
    expect(mediaServiceMock.upload).toHaveBeenCalledWith(
      expect.objectContaining({
        mimetype: 'image/png',
        originalname: 'enhanced-garment.png',
      }),
      expect.objectContaining({
        folder: 'products/ai-enhanced',
      }),
    );
  });
});
