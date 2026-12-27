package controller

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relay"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func withBillingDisabled(t *testing.T) {
	t.Helper()
	original := operation_setting.BillingDisabled
	operation_setting.BillingDisabled = true
	t.Cleanup(func() {
		operation_setting.BillingDisabled = original
	})
}

func TestBillingDisabledBypassesQuotaAndUnpricedModelGates(t *testing.T) {
	withSelfUseModeDisabled(t)
	withBillingDisabled(t)

	db := setupModelListControllerTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.Token{}, &model.Log{}))

	user := model.User{
		Username: "selfuse",
		Password: "hashed-password",
		Role:     common.RoleRootUser,
		Status:   common.UserStatusEnabled,
		Group:    "default",
		Quota:    0,
	}
	require.NoError(t, db.Create(&user).Error)

	exhaustedToken := model.Token{
		UserId:         user.Id,
		Key:            "selfusekey12345678901234567890123456789012345678",
		Status:         common.TokenStatusExhausted,
		Name:           "exhausted-key",
		ExpiredTime:    -1,
		RemainQuota:    0,
		UnlimitedQuota: false,
	}
	require.NoError(t, db.Create(&exhaustedToken).Error)

	channel := model.Channel{
		Name:   "self-channel",
		Type:   constant.ChannelTypeOpenAI,
		Status: common.ChannelStatusEnabled,
		Key:    "sk-upstream",
		Models: "unpriced-custom-model",
		Group:  "default",
	}
	require.NoError(t, db.Create(&channel).Error)
	require.NoError(t, channel.AddAbilities(db))

	t.Run("exhausted non-unlimited token remains valid", func(t *testing.T) {
		validated, err := model.ValidateUserToken(exhaustedToken.Key)
		require.NoError(t, err)
		require.NotNil(t, validated)
		assert.Equal(t, exhaustedToken.Id, validated.Id)
	})

	t.Run("ListModels includes unpriced model even when self-use option is off", func(t *testing.T) {
		recorder := httptest.NewRecorder()
		ctx, _ := gin.CreateTestContext(recorder)
		ctx.Request = httptest.NewRequest(http.MethodGet, "/v1/models", nil)
		ctx.Set("id", user.Id)
		common.SetContextKey(ctx, constant.ContextKeyUserGroup, "default")

		ListModels(ctx, constant.ChannelTypeOpenAI)
		payload := decodeListModelsPayload(t, recorder)
		require.True(t, payload.Success)

		var modelIDs []string
		for _, item := range payload.Data {
			modelIDs = append(modelIDs, item.Id)
		}
		assert.Contains(t, modelIDs, "unpriced-custom-model")
	})

	t.Run("PrepareRequestBilling allows zero-quota user and unpriced model without pre-consuming", func(t *testing.T) {
		recorder := httptest.NewRecorder()
		ctx, _ := gin.CreateTestContext(recorder)
		ctx.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
		maxTokens := uint(256)
		info := &relaycommon.RelayInfo{
			UserId:           user.Id,
			UserGroup:        "default",
			UsingGroup:       "default",
			OriginModelName:  "unpriced-custom-model",
			BillingModelName: "unpriced-custom-model",
			Request: &dto.GeneralOpenAIRequest{
				Model:     "unpriced-custom-model",
				MaxTokens: &maxTokens,
			},
		}

		apiErr := relay.PrepareRequestBilling(ctx, info)
		require.Nil(t, apiErr)
		assert.True(t, info.PriceData.FreeModel)
		assert.Zero(t, info.PriceData.QuotaToPreConsume)
		assert.Nil(t, info.Billing)
	})

	t.Run("PrepareImageBillingForRequest preserves bounds while skipping quota reservation", func(t *testing.T) {
		recorder := httptest.NewRecorder()
		ctx, _ := gin.CreateTestContext(recorder)
		ctx.Request = httptest.NewRequest(http.MethodPost, "/v1/images/generations", nil)
		info := &relaycommon.RelayInfo{
			UserId:          user.Id,
			OriginModelName: "unpriced-image-model",
		}

		outOfBoundsErr := service.PrepareImageBillingForRequest(ctx, info, dto.MaxImageN+1)
		require.NotNil(t, outOfBoundsErr)
		assert.Equal(t, http.StatusBadRequest, outOfBoundsErr.StatusCode)

		okErr := service.PrepareImageBillingForRequest(ctx, info, 2)
		require.Nil(t, okErr)
		assert.Equal(t, 2, info.ImageRequestCount)
		assert.True(t, info.PriceData.FreeModel)
		assert.Zero(t, info.PriceData.QuotaToPreConsume)
	})

	t.Run("Realtime and Midjourney and Task recalculation charge zero quota", func(t *testing.T) {
		recorder := httptest.NewRecorder()
		ctx, _ := gin.CreateTestContext(recorder)
		ctx.Request = httptest.NewRequest(http.MethodGet, "/v1/realtime", nil)
		info := &relaycommon.RelayInfo{
			UserId:          user.Id,
			OriginModelName: "gpt-4o-realtime-preview",
		}

		charged, err := service.PreWssConsumeQuota(ctx, info, &dto.RealtimeUsage{TotalTokens: 500})
		require.NoError(t, err)
		assert.Zero(t, charged)

		mjTask := &model.Midjourney{}
		prepared, mjErr := service.PrepareMidjourneyTaskBilling(info, mjTask, 50000, true)
		require.NoError(t, mjErr)
		assert.False(t, prepared)
		assert.Zero(t, mjTask.Quota)

		asyncTask := &model.Task{UserId: user.Id, Quota: 0}
		assert.False(t, service.RecalculateTaskQuotaByTokens(ctx, asyncTask, 1200))
	})
}
