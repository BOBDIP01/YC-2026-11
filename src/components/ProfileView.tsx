import React, { useState } from 'react';
import { MasterProfile, DigitalCard, SubscriptionState, AiUsageType } from '../types';
import { MasterProfileEditor } from './MasterProfileEditor';
import { AIBioModal } from './AIBioModal';
import { AvatarManagerModal } from './AvatarManagerModal';
import { User, Briefcase, Globe, Sparkles } from 'lucide-react';

interface ProfileViewProps {
  profile: MasterProfile;
  activeCard: DigitalCard;
  onUpdateProfile: (updated: MasterProfile) => void;
  onUpdateCard: (updated: DigitalCard) => void;
  subscription?: SubscriptionState;
  onConsumeAiCoin?: (usageType: AiUsageType, label: string) => boolean;
  onOpenSubscriptionModal?: (reason?: string) => void;
}

type ProfileSectionKey = 'personal' | 'work' | 'socials' | 'beyond';

export const ProfileView: React.FC<ProfileViewProps> = ({
  profile,
  activeCard,
  onUpdateProfile,
  onUpdateCard,
  subscription,
  onConsumeAiCoin,
  onOpenSubscriptionModal,
}) => {
  const [activeSection, setActiveSection] = useState<ProfileSectionKey>('personal');
  const [isBioModalOpen, setIsBioModalOpen] = useState(false);
  const [isAvatarModalOpen, setIsAvatarModalOpen] = useState(false);
  const [avatarModalTab, setAvatarModalTab] = useState<'vault' | 'library' | 'camera' | 'ai'>('vault');

  const tabs: Array<{
    id: ProfileSectionKey;
    label: string;
    icon: React.ReactNode;
    activeClass: string;
  }> = [
    {
      id: 'personal',
      label: 'Identity',
      icon: <User className="h-3.5 w-3.5" />,
      activeClass: 'bg-rose-600/90 text-white shadow-sm',
    },
    {
      id: 'work',
      label: 'Work',
      icon: <Briefcase className="h-3.5 w-3.5" />,
      activeClass: 'bg-indigo-600 text-white shadow-sm',
    },
    {
      id: 'socials',
      label: 'Socials',
      icon: <Globe className="h-3.5 w-3.5" />,
      activeClass: 'bg-cyan-600 text-white shadow-sm',
    },
    {
      id: 'beyond',
      label: 'Portfolio',
      icon: <Sparkles className="h-3.5 w-3.5" />,
      activeClass: 'bg-amber-500 text-slate-950 font-bold shadow-sm',
    },
  ];

  return (
    <div className="mx-auto w-full max-w-4xl px-3 sm:px-6 py-4 sm:py-6 space-y-4">
      {/* Lean Profile Header */}
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-white tracking-tight">Profile</h1>
          <p className="text-xs text-slate-400">
            Fill once — shared across all your digital cards
          </p>
        </div>
      </div>

      {/* Clean 4-Tab Bar: Identity | Work | Socials | Portfolio */}
      <div className="grid grid-cols-4 gap-1.5 rounded-2xl border border-slate-800 bg-slate-900/80 p-1.5 backdrop-blur-md">
        {tabs.map((tab) => {
          const isActive = activeSection === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveSection(tab.id)}
              className={`flex items-center justify-center gap-1.5 py-2.5 px-2 rounded-xl text-xs font-semibold transition ${
                isActive
                  ? tab.activeClass
                  : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              {tab.icon}
              <span className="truncate">{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Active Section Content */}
      <div className="rounded-2xl border border-slate-800/90 bg-slate-900/70 p-4 sm:p-5 shadow-lg">
        <MasterProfileEditor
          sectionMode={activeSection}
          profile={profile}
          activeCard={activeCard}
          onUpdateProfile={onUpdateProfile}
          onUpdateCard={onUpdateCard}
          onConsumeAiCoin={onConsumeAiCoin}
          onOpenBioModal={() => setIsBioModalOpen(true)}
          onOpenAvatarModal={(tab) => {
            setAvatarModalTab(tab);
            setIsAvatarModalOpen(true);
          }}
        />
      </div>

      <AIBioModal
        isOpen={isBioModalOpen}
        onClose={() => setIsBioModalOpen(false)}
        profile={profile}
        subscription={subscription}
        onConsumeAiCoin={onConsumeAiCoin}
        onOpenSubscriptionModal={onOpenSubscriptionModal}
        onUpdateBio={(newBio, newHeadline) => {
          onUpdateProfile({
            ...profile,
            bio: newBio,
            headline: newHeadline || profile.headline,
            workData: {
              role: profile.workData?.role ?? profile.role ?? '',
              company: profile.workData?.company ?? profile.company ?? '',
              email: profile.workData?.email ?? profile.email ?? '',
              phone: profile.workData?.phone ?? profile.phone ?? '',
              website: profile.workData?.website ?? profile.website ?? '',
              ...(profile.workData || {}),
              bio: newBio,
            },
          });
        }}
      />

      <AvatarManagerModal
        isOpen={isAvatarModalOpen}
        onClose={() => setIsAvatarModalOpen(false)}
        profile={profile}
        onUpdateProfile={onUpdateProfile}
        initialTab={avatarModalTab}
        subscription={subscription}
        onConsumeAiCoin={onConsumeAiCoin}
        onOpenSubscriptionModal={onOpenSubscriptionModal}
        activeCard={activeCard}
        onUpdateCard={onUpdateCard}
      />
    </div>
  );
};
