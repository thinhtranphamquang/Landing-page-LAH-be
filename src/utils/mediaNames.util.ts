// Object-name patterns for private CMS media. Shared by routes and services (no route imports in services).
export const imageNamePattern = /^[a-f0-9-]{36}\.(png|jpg|webp)$/;
export const videoNamePattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(mp4|webm)$/;
