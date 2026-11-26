import React, { useState, useRef, useEffect } from 'react';
import { X, Shuffle, Upload, Check } from 'lucide-react';
import { generateAvatarBatch, generateRandomAvatarBatch } from '../../utils/avatarGenerator';

export interface AvatarPickerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (avatarUrl: string) => void;
  currentAvatar?: string;
}

export const AvatarPickerModal: React.FC<AvatarPickerModalProps> = ({
  isOpen,
  onClose,
  onSelect,
  currentAvatar,
}) => {
  const [avatars, setAvatars] = useState<{ id: string; url: string; seed: string }[]>([]);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const createBatch = () => {
    if (currentAvatar) {
      const currentItem = {
        id: 'avatar-slot-0',
        url: currentAvatar,
        seed: 'current-avatar',
      };
      const randomRest = generateRandomAvatarBatch(17);
      return [currentItem, ...randomRest];
    }
    return generateAvatarBatch(18);
  };

  useEffect(() => {
    if (isOpen) {
      setAvatars(createBatch());
      setHoveredIndex(null);
    }
  }, [isOpen, currentAvatar]);

  const selectedIndex = currentAvatar
    ? avatars.findIndex((a) => a.url === currentAvatar)
    : -1;
  const defaultIndex = selectedIndex !== -1 ? selectedIndex : currentAvatar ? 0 : -1;
  const activeIndex = hoveredIndex !== null ? hoveredIndex : defaultIndex;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleShuffle = () => {
    setHoveredIndex(null);
    if (currentAvatar) {
      const currentItem = {
        id: 'avatar-slot-0',
        url: currentAvatar,
        seed: 'current-avatar',
      };
      const randomRest = generateRandomAvatarBatch(17);
      setAvatars([currentItem, ...randomRest]);
    } else {
      setAvatars(generateRandomAvatarBatch(18));
    }
  };

  const handleUploadClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !file.type.startsWith('image/')) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const dataUrl = event.target?.result as string;
      if (dataUrl) {
        onSelect(dataUrl);
        onClose();
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/45 backdrop-blur-[2px] p-4 select-none animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className="w-[500px] max-w-[95vw] bg-[var(--color-surface-elevated)] rounded-[18px] shadow-[inset_0_0_0_1px_var(--color-border),0_20px_50px_rgba(0,0,0,0.16)] p-6 relative flex flex-col transition-all animate-in zoom-in-95 duration-150 text-[var(--color-text)]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between pb-1">
          <h3 className="text-[16px] font-semibold text-[var(--color-text)] tracking-tight">
            选择个人头像
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-[8px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] flex items-center justify-center transition-colors cursor-pointer"
            title="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Avatars Grid: 3 rows x 6 columns (18 avatars, no outer shadow ring) */}
        <div
          className="grid grid-cols-6 gap-x-3 gap-y-3 my-4 justify-items-center"
          onMouseLeave={() => setHoveredIndex(null)}
        >
          {avatars.map((item, index) => {
            const isSelected = index === activeIndex;
            return (
              <button
                key={`avatar-slot-${index}`}
                type="button"
                onMouseEnter={() => setHoveredIndex(index)}
                onClick={() => {
                  onSelect(item.url);
                  onClose();
                }}
                className={`w-[56px] h-[56px] rounded-full flex items-center justify-center cursor-pointer p-0.5 active:scale-95 relative transition-transform duration-100 ${
                  isSelected
                    ? 'bg-[var(--color-surface-muted)] scale-105'
                    : 'bg-[#ededef] dark:bg-neutral-800 opacity-85 hover:opacity-100'
                }`}
                title="选择此头像"
              >
                <img
                  src={item.url}
                  alt="Avatar option"
                  className="w-full h-full object-contain rounded-full pointer-events-none"
                  loading="eager"
                  decoding="sync"
                />
                {index === defaultIndex && (
                  <span className="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-[var(--color-text)] text-[var(--color-surface)] flex items-center justify-center">
                    <Check className="w-2.5 h-2.5 stroke-[3]" />
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Footer Actions: Flat buttons without outer shadows */}
        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={handleShuffle}
            className="h-8 px-3.5 rounded-[8px] bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text)] flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Shuffle className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
            <span>随机换一批</span>
          </button>

          <button
            type="button"
            onClick={handleUploadClick}
            className="h-8 px-3.5 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] hover:opacity-90 text-[12.5px] font-medium flex items-center gap-1.5 transition-opacity cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>上传本地图片</span>
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={handleFileChange}
          />
        </div>
      </div>
    </div>
  );
};
