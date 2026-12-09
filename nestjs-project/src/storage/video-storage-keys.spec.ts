import { videoStorageKeys } from './video-storage-keys';

describe('videoStorageKeys', () => {
  const id = '0b7c1e2a-1111-4222-8333-944445555666';

  it('should place every object of a video under the same prefix', () => {
    const prefix = videoStorageKeys.prefix(id);

    expect(prefix).toBe(`videos/${id}/`);
    expect(videoStorageKeys.original(id).startsWith(prefix)).toBe(true);
    expect(videoStorageKeys.processed(id).startsWith(prefix)).toBe(true);
    expect(videoStorageKeys.thumbnail(id).startsWith(prefix)).toBe(true);
  });

  it('should use deterministic object names', () => {
    expect(videoStorageKeys.original(id)).toBe(`videos/${id}/original`);
    expect(videoStorageKeys.processed(id)).toBe(`videos/${id}/processed.mp4`);
    expect(videoStorageKeys.thumbnail(id)).toBe(`videos/${id}/thumbnail.jpg`);
  });
});
