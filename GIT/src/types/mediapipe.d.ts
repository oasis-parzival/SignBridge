declare module '@mediapipe/hands' {
    export interface NormalizedLandmark {
        x: number;
        y: number;
        z: number;
    }

    export interface Results {
        image: HTMLVideoElement | HTMLCanvasElement | ImageBitmap;
        multiHandLandmarks?: NormalizedLandmark[][];
        multiHandedness?: any[];
    }

    export interface HandsOptions {
        locateFile?: (file: string) => string;
    }

    export interface HandsConfig {
        maxNumHands?: number;
        modelComplexity?: 0 | 1;
        minDetectionConfidence?: number;
        minTrackingConfidence?: number;
    }

    export class Hands {
        constructor(options: HandsOptions);
        setOptions(config: HandsConfig): void;
        onResults(callback: (results: Results) => void): void;
        send(inputs: { image: HTMLVideoElement | HTMLCanvasElement | ImageBitmap }): Promise<void>;
        close(): void;
    }
}

declare module '@mediapipe/camera_utils' {
    export interface CameraOptions {
        onFrame: () => Promise<void> | void;
        width?: number;
        height?: number;
    }

    export class Camera {
        constructor(videoElement: HTMLVideoElement, options: CameraOptions);
        start(): Promise<void>;
        stop(): void;
    }
}
